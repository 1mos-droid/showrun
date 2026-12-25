import fs from "node:fs/promises";
import { isCursorVisualType } from "../../../src/shared/cursorVisualTypes";
import {
	CURSOR_SAMPLE_INTERVAL_MS,
	CURSOR_TELEMETRY_VERSION,
	MAX_CURSOR_SAMPLES,
} from "../constants";
import {
	isLikelyLinuxWaylandSession,
	LINUX_PORTAL_SCREEN_SOURCE_ID,
} from "../register/sourceMapping";
import { getSourceArea } from "../sourceArea";
import {
	activeCursorSamples,
	currentCursorVisualType,
	cursorCaptureAccumulatedPausedMs,
	cursorCaptureInterval,
	cursorCapturePauseStartedAtMs,
	cursorCaptureStartTimeMs,
	isCursorCaptureActive,
	linuxCursorScreenPoint,
	pendingCursorSamples,
	portalDisplayId,
	portalMonitorActive,
	portalShare,
	portalShareRect,
	selectedSource,
	selectedWindowBounds,
	setActiveCursorSamples,
	setCursorCaptureAccumulatedPausedMs,
	setCursorCaptureInterval,
	setCursorCapturePauseStartedAtMs,
	setPendingCursorSamples,
	windowsNativeCaptureActive,
	windowsWindowCaptureSize,
} from "../state";
import type { CursorInteractionType, CursorTelemetryPoint, CursorVisualType } from "../types";
import { getScreen, getTelemetryPathForVideo } from "../utils";
import { isPointInRect, normalizePointInRect } from "./hyprlandShare";
import { isLookingUp } from "./lookups";

let activeRecordingZoomMarkers: CursorTelemetryPoint[] = [];

export function clamp(value: number, min: number, max: number) {
	return Math.min(max, Math.max(min, value));
}

export function normalizeCursorTelemetrySamples(rawSamples: unknown): CursorTelemetryPoint[] {
	const samples = Array.isArray(rawSamples)
		? rawSamples
		: Array.isArray((rawSamples as { samples?: unknown[] } | null | undefined)?.samples)
			? ((rawSamples as { samples: unknown[] }).samples ?? [])
			: [];
	let pointerCount = 0;

	return samples
		.filter(
			(sample: Partial<CursorTelemetryPoint> | null) =>
				sample?.interactionType === "manual-zoom" ||
				typeof sample?.cursorVisible === "boolean" ||
				pointerCount++ < MAX_CURSOR_SAMPLES,
		)
		.filter((sample: unknown) => Boolean(sample && typeof sample === "object"))
		.map((sample: unknown) => {
			const point = sample as Partial<CursorTelemetryPoint>;
			return {
				timeMs:
					typeof point.timeMs === "number" && Number.isFinite(point.timeMs)
						? Math.max(0, point.timeMs)
						: 0,
				cx:
					typeof point.cx === "number" && Number.isFinite(point.cx)
						? clamp(point.cx, 0, 1)
						: 0.5,
				cy:
					typeof point.cy === "number" && Number.isFinite(point.cy)
						? clamp(point.cy, 0, 1)
						: 0.5,
				interactionType:
					point.interactionType === "click" ||
					point.interactionType === "double-click" ||
					point.interactionType === "right-click" ||
					point.interactionType === "middle-click" ||
					point.interactionType === "move" ||
					point.interactionType === "mouseup" ||
					point.interactionType === "manual-zoom"
						? point.interactionType
						: undefined,
				...(point.mouseButton === 1 || point.mouseButton === 2 || point.mouseButton === 3
					? { mouseButton: point.mouseButton }
					: {}),
				cursorType: isCursorVisualType(point.cursorType) ? point.cursorType : undefined,
				...(typeof point.cursorVisible === "boolean"
					? { cursorVisible: point.cursorVisible }
					: {}),
			};
		})
		.sort((a, b) => a.timeMs - b.timeMs);
}

export async function writeCursorTelemetry(videoPath: string, samples: unknown) {
	const telemetryPath = getTelemetryPathForVideo(videoPath);
	const normalizedSamples = normalizeCursorTelemetrySamples(samples);

	if (normalizedSamples.length === 0) {
		await fs.rm(telemetryPath, { force: true });
		return normalizedSamples;
	}

	await fs.writeFile(
		telemetryPath,
		JSON.stringify({ version: CURSOR_TELEMETRY_VERSION, samples: normalizedSamples }),
		"utf-8",
	);

	return normalizedSamples;
}

export function stopCursorCapture() {
	if (cursorCaptureInterval) {
		clearTimeout(cursorCaptureInterval);
		setCursorCaptureInterval(null);
	}
}

export function clearActiveCursorTelemetry() {
	setActiveCursorSamples([]);
	activeRecordingZoomMarkers = [];
}

let lastResumeMs = 0;
export function resetCursorCaptureClock() {
	lastResumeMs = 0;
	setCursorCaptureAccumulatedPausedMs(0);
	setCursorCapturePauseStartedAtMs(null);
}

export function isCursorCapturePaused() {
	return cursorCapturePauseStartedAtMs !== null;
}

function releaseHeldCursorButtons(timeMs: number) {
	const held = new Set<1 | 2 | 3>();
	for (const sample of activeCursorSamples) {
		if (sample.interactionType === "mouseup") {
			if (sample.mouseButton) held.delete(sample.mouseButton);
			else held.clear();
		} else if (sample.mouseButton && sample.interactionType !== "move") {
			held.add(sample.mouseButton);
		}
	}
	const last = activeCursorSamples[activeCursorSamples.length - 1];
	if (last)
		for (const button of held) {
			pushCursorSample(last.cx, last.cy, timeMs, "mouseup", last.cursorType, button);
		}
}

export function pauseCursorCapture(pausedAtMs: number) {
	if (cursorCapturePauseStartedAtMs !== null) {
		return;
	}

	releaseHeldCursorButtons(getCursorCaptureElapsedMs(pausedAtMs));
	setCursorCapturePauseStartedAtMs(pausedAtMs);
}

export function pauseCursorCaptureAtBoundary(pausedAtMs: number) {
	if (cursorCapturePauseStartedAtMs !== null) {
		return;
	}

	const pausedElapsedMs = getCursorCaptureElapsedMs(pausedAtMs);
	setActiveCursorSamples(
		activeCursorSamples.filter((sample) => sample.timeMs <= pausedElapsedMs),
	);
	activeRecordingZoomMarkers = activeRecordingZoomMarkers.filter(
		(marker) => marker.timeMs <= pausedElapsedMs,
	);
	releaseHeldCursorButtons(getCursorCaptureElapsedMs(pausedAtMs));
	setCursorCapturePauseStartedAtMs(pausedAtMs);
}

export function resumeCursorCapture(resumedAtMs: number) {
	if (cursorCapturePauseStartedAtMs === null) {
		return;
	}

	lastResumeMs = resumedAtMs;
	const pauseDurationMs = Math.max(0, resumedAtMs - cursorCapturePauseStartedAtMs);
	setCursorCaptureAccumulatedPausedMs(cursorCaptureAccumulatedPausedMs + pauseDurationMs);
	setCursorCapturePauseStartedAtMs(null);
}

export function getCursorCaptureElapsedMs(nowMs = Date.now()) {
	if (!Number.isFinite(cursorCaptureStartTimeMs) || cursorCaptureStartTimeMs <= 0) {
		return 0;
	}

	const safeNowMs = Math.max(cursorCaptureStartTimeMs, nowMs);
	const activePauseDurationMs =
		cursorCapturePauseStartedAtMs === null
			? 0
			: Math.max(0, safeNowMs - cursorCapturePauseStartedAtMs);

	return Math.max(
		0,
		safeNowMs -
			cursorCaptureStartTimeMs -
			Math.max(0, cursorCaptureAccumulatedPausedMs) -
			activePauseDurationMs,
	);
}

function getFreshLinuxCursor(nowMs = Date.now()) {
	const cached = process.platform === "linux" ? linuxCursorScreenPoint : null;
	if (!cached) return null;
	// X11 tells of every move, so a pointer it is silent about still rests there.
	return cached.space === "x11-root" || nowMs - cached.updatedAt <= 1000 ? cached : null;
}

/**
 * The cursor in DIP. Electron cannot read the global pointer on Wayland, and
 * on X11 it only knows where one of its own windows last saw it. There the
 * interaction capture's position is the only one that moves.
 */
export function getCursorScreenPoint() {
	const cached = getFreshLinuxCursor();
	if (!cached) return getScreen().getCursorScreenPoint();
	const point = { x: cached.x, y: cached.y };
	return cached.space === "x11-root" ? getScreen().screenToDipPoint(point) : point;
}

// Newly opened evdev descriptors use CLOCK_REALTIME. Compare the
// occurrence time, since a queued read may complete after resume.
export function isCurrentWaylandEvent(eventMs: number) {
	return !isCursorCapturePaused() && eventMs >= Math.max(cursorCaptureStartTimeMs, lastResumeMs);
}

/** The display being recorded, or null for a window. */
export function capturedDisplay() {
	const portal = selectedSource?.id === LINUX_PORTAL_SCREEN_SOURCE_ID;

	const id = portal ? portalDisplayId : selectedSource?.display_id;
	if (!id) return null;
	const displays = getScreen().getAllDisplays();
	return displays.find((d) => d.id === Number(id)) ?? null;
}

/** Whether a Hyprland picker share (window, region, monitor or workspace) is being followed. */
function followingPortalShare() {
	return Boolean(portalShare) && selectedSource?.id === LINUX_PORTAL_SCREEN_SOURCE_ID;
}

export function isWaylandPressInCapture() {
	const cursor = getFreshLinuxCursor();
	if (cursor?.space !== "dip" || cursor.updatedAt < lastResumeMs) return false;
	// The shared window or region is the recording, so only the pointer
	// inside it is. While it is off screen, nothing is.
	if (followingPortalShare())
		return Boolean(portalShareRect && isPointInRect(cursor, portalShareRect));
	if (!selectedSource?.id?.startsWith("screen:")) return true;
	const display = capturedDisplay();
	if (!display) return false;
	const { x, y, width, height } = display.bounds;
	return cursor.x >= x && cursor.y >= y && cursor.x < x + width && cursor.y < y + height;
}

export function releaseWaylandButton(button: 1 | 2 | 3, eventMs: number) {
	const timeMs = getCursorCaptureElapsedMs(eventMs);
	const point = getFreshLinuxCursor()?.space === "dip" ? getNormalizedCursorPoint() : null;
	if (point) {
		pushCursorSample(point.cx, point.cy, timeMs, "mouseup", undefined, button);
		return;
	}
	// An IPC failure is not movement to the origin. End the hold at the
	// recorded press location if no valid endpoint is available.
	for (let i = activeCursorSamples.length - 1; i >= 0; i--) {
		const press = activeCursorSamples[i];
		if (press.mouseButton !== button || press.timeMs > timeMs) continue;
		if (press.interactionType !== "mouseup")
			pushCursorSample(press.cx, press.cy, timeMs, "mouseup", undefined, button);
		break;
	}
}

function usingHyprlandPointer() {
	return (
		process.platform === "linux" &&
		Boolean(process.env.HYPRLAND_INSTANCE_SIGNATURE) &&
		isLikelyLinuxWaylandSession(process.env)
	);
}

export function getNormalizedCursorPoint() {
	if (usingHyprlandPointer() && !isWaylandPressInCapture()) return null;
	if (usingHyprlandPointer() && followingPortalShare()) {
		// Hyprland's cursor and the share's rectangle are both in its layout
		// coordinates, so no Electron display is involved.
		const cursor = getFreshLinuxCursor();
		return cursor && portalShareRect ? normalizePointInRect(cursor, portalShareRect) : null;
	}
	if (isLookingUp()) return null;
	const screen = getScreen();
	const screenCursor = getCursorScreenPoint();
	const isWindowSource = selectedSource?.id?.startsWith("window:") === true;
	if (isWindowSource && process.platform === "win32" && windowsNativeCaptureActive) {
		const captureSize = windowsWindowCaptureSize;
		const hasCaptureSize = captureSize && captureSize.sourceId === selectedSource?.id;
		const physicalOrigin =
			(hasCaptureSize ? captureSize.physicalOrigin : undefined) ??
			selectedWindowBounds?.physicalOrigin;
		if (physicalOrigin && hasCaptureSize) {
			const pixel = screen.dipToScreenPoint(screenCursor);
			return {
				cx: clamp((pixel.x - physicalOrigin.x) / captureSize.width, 0, 1),
				cy: clamp((pixel.y - physicalOrigin.y) / captureSize.height, 0, 1),
			};
		}
		if (!selectedWindowBounds) return null;
	}

	// Areas are fixed rectangles, so they normalize like a window that never moves.
	const windowBounds = isWindowSource ? selectedWindowBounds : getSourceArea(selectedSource);
	const x11Cursor = getFreshLinuxCursor();
	if (windowBounds && x11Cursor?.space === "x11-root") {
		// X11 tells both in the pixels of its whole screen.
		return normalizePointInRect(x11Cursor, windowBounds);
	}
	if (windowBounds) {
		const primarySf =
			process.platform !== "darwin" ? screen.getPrimaryDisplay().scaleFactor || 1 : 1;
		const sf =
			process.platform === "win32" || process.platform === "darwin"
				? 1
				: getScreen().getDisplayNearestPoint({
						x: windowBounds.x / primarySf,
						y: windowBounds.y / primarySf,
					}).scaleFactor || 1;
		const width = Math.max(1, windowBounds.width / sf);
		const height = Math.max(1, windowBounds.height / sf);

		return {
			cx: clamp((screenCursor.x - windowBounds.x / sf) / width, 0, 1),
			cy: clamp((screenCursor.y - windowBounds.y / sf) / height, 0, 1),
		};
	}

	const sourceDisplay = capturedDisplay();
	// A portal selection can be opaque. Never jump between monitors based
	// on pointer position when we cannot identify the recorded monitor.
	if (
		!sourceDisplay &&
		selectedSource?.id === LINUX_PORTAL_SCREEN_SOURCE_ID &&
		process.platform === "linux" &&
		process.env.HYPRLAND_INSTANCE_SIGNATURE
	)
		return null;
	const display = sourceDisplay ?? screen.getDisplayNearestPoint(screenCursor);
	const bounds = display.bounds;
	const width = Math.max(1, bounds.width);
	const height = Math.max(1, bounds.height);

	const cx = clamp((screenCursor.x - bounds.x) / width, 0, 1);
	const cy = clamp((screenCursor.y - bounds.y) / height, 0, 1);
	return { cx, cy };
}

/** A window's place as this system tells it, in Electron's DIP coordinates. */
export function toDesktopPoints(area: { x: number; y: number; width: number; height: number }) {
	const screen = getScreen();
	const primarySf =
		process.platform !== "darwin" ? screen.getPrimaryDisplay().scaleFactor || 1 : 1;
	const sf =
		process.platform === "win32" || process.platform === "darwin"
			? 1
			: screen.getDisplayNearestPoint({ x: area.x / primarySf, y: area.y / primarySf })
					.scaleFactor || 1;
	return {
		x: area.x / sf,
		y: area.y / sf,
		width: Math.max(1, area.width / sf),
		height: Math.max(1, area.height / sf),
	};
}

/**
 * What is being recorded (a window, an area or a display) as a rectangle on
 * the desktop, in Electron's DIP coordinates. It is found the way
 * getNormalizedCursorPoint finds it, so both agree on where a point falls.
 */
export function recordedAreaBounds() {
	const screen = getScreen();
	const isWindowSource = selectedSource?.id?.startsWith("window:") === true;
	if (isWindowSource && process.platform === "win32" && windowsNativeCaptureActive) {
		const captureSize = windowsWindowCaptureSize;
		const hasCaptureSize = captureSize && captureSize.sourceId === selectedSource?.id;
		const physicalOrigin =
			(hasCaptureSize ? captureSize.physicalOrigin : undefined) ??
			selectedWindowBounds?.physicalOrigin;
		if (physicalOrigin && hasCaptureSize) {
			// Windows' own window recorder works in physical pixels.
			const { x, y } = screen.screenToDipPoint(physicalOrigin);
			const end = screen.screenToDipPoint({
				x: physicalOrigin.x + captureSize.width,
				y: physicalOrigin.y + captureSize.height,
			});
			return { x, y, width: Math.max(1, end.x - x), height: Math.max(1, end.y - y) };
		}
	}
	const area = isWindowSource ? selectedWindowBounds : getSourceArea(selectedSource);
	if (area) return toDesktopPoints(area);
	const bounds = isWindowSource ? null : capturedDisplay()?.bounds;
	return bounds
		? {
				x: bounds.x,
				y: bounds.y,
				width: Math.max(1, bounds.width),
				height: Math.max(1, bounds.height),
			}
		: null;
}

/** Whether this computer tells Showrun where the pointer is in what is captured. */
export function isPointerKnown() {
	if (process.platform !== "linux" || !isLikelyLinuxWaylandSession(process.env)) return true;
	return usingHyprlandPointer() && Boolean(portalMonitorActive || portalShare);
}

/** Whether the pointer is over what is captured, and not somewhere else on the desktop. */
export function isPointerInCapture() {
	if (usingHyprlandPointer()) return isWaylandPressInCapture();
	const area = recordedAreaBounds();
	return !area || isPointInRect(getCursorScreenPoint(), area);
}

export function getHookCursorScreenPoint(
	event:
		| {
				x?: number;
				y?: number;
				data?: { x?: number; y?: number; screenX?: number; screenY?: number };
				screenX?: number;
				screenY?: number;
		  }
		| null
		| undefined,
): { x: number; y: number } | null {
	const rawX = event?.x ?? event?.data?.x ?? event?.screenX ?? event?.data?.screenX;
	const rawY = event?.y ?? event?.data?.y ?? event?.screenY ?? event?.data?.screenY;

	if (
		typeof rawX !== "number" ||
		!Number.isFinite(rawX) ||
		typeof rawY !== "number" ||
		!Number.isFinite(rawY)
	) {
		return null;
	}

	return { x: rawX, y: rawY };
}

type SampleListener = (sample: CursorTelemetryPoint) => void;
let sampleListener: SampleListener | null = null;
/** Tells of every sample at the moment it comes in, until `null` is given. */
export function listenToCursorSamples(listener: SampleListener | null) {
	sampleListener = listener;
}

/** When a moment of the recording was, on the computer's clock. */
export function atCursorCaptureTime(timeMs: number) {
	return cursorCaptureStartTimeMs + Math.max(0, cursorCaptureAccumulatedPausedMs) + timeMs;
}

export function pushCursorSample(
	cx: number,
	cy: number,
	timeMs: number,
	interactionType: CursorInteractionType = "move",
	cursorType?: CursorVisualType,
	mouseButton?: 1 | 2 | 3,
) {
	// evdev batches can arrive after a newer cursor sample.
	let index = activeCursorSamples.length;
	while (index > 0 && activeCursorSamples[index - 1].timeMs > timeMs) index--;
	const sample: CursorTelemetryPoint = {
		timeMs: Math.max(0, timeMs),
		cx,
		cy,
		interactionType,
		cursorType: cursorType ?? currentCursorVisualType,
		...(mouseButton ? { mouseButton } : {}),
	};
	activeCursorSamples.splice(index, 0, sample);
	sampleListener?.(sample);

	if (activeCursorSamples.length > MAX_CURSOR_SAMPLES) {
		activeCursorSamples.shift();
	}
}

export function sampleCursorPoint() {
	const point = getNormalizedCursorPoint();
	if (!point) return;
	pushCursorSample(point.cx, point.cy, getCursorCaptureElapsedMs(), "move");
}

export function captureRecordingZoomMarker(nowMs = Date.now()) {
	if (!isCursorCaptureActive || isCursorCapturePaused()) return false;
	// Manual markers are intentional, even without a usable pointer.
	const point =
		getNormalizedCursorPoint() ??
		(usingHyprlandPointer() || isLookingUp() ? { cx: 0.5, cy: 0.5 } : null);
	if (!point) return false;
	activeRecordingZoomMarkers.push({
		...point,
		timeMs: getCursorCaptureElapsedMs(nowMs),
		interactionType: "manual-zoom",
	});
	return true;
}

export function snapshotBrowserCursor() {
	releaseHeldCursorButtons(getCursorCaptureElapsedMs());
	return [...activeCursorSamples, ...activeRecordingZoomMarkers];
}
export async function persistPendingCursorTelemetry(videoPath: string) {
	const snapshot = pendingCursorSamples;
	await persistCursorSnapshot(videoPath, snapshot);
	if (snapshot === pendingCursorSamples) setPendingCursorSamples([]);
}
export async function persistCursorSnapshot(
	videoPath: string,
	samples: readonly CursorTelemetryPoint[],
) {
	const telemetryPath = getTelemetryPathForVideo(videoPath);
	if (samples.length > 0) {
		await fs.writeFile(
			telemetryPath,
			JSON.stringify({
				version: CURSOR_TELEMETRY_VERSION,
				samples: [...samples].sort((a, b) => a.timeMs - b.timeMs),
			}),
			"utf-8",
		);
	}
}

export function snapshotCursorTelemetryForPersistence() {
	if (activeCursorSamples.length === 0 && activeRecordingZoomMarkers.length === 0) {
		return;
	}

	if (pendingCursorSamples.length === 0) {
		setPendingCursorSamples([...activeCursorSamples, ...activeRecordingZoomMarkers]);
		return;
	}

	let lastPendingPointerMs = -1;
	const pendingMarkers = new Set<CursorTelemetryPoint>();
	for (const sample of pendingCursorSamples) {
		if (sample.interactionType === "manual-zoom") pendingMarkers.add(sample);
		else lastPendingPointerMs = sample.timeMs;
	}
	setPendingCursorSamples([
		...pendingCursorSamples,
		...activeCursorSamples.filter((sample) => sample.timeMs > lastPendingPointerMs),
		...activeRecordingZoomMarkers.filter((marker) => !pendingMarkers.has(marker)),
	]);
}

export function startCursorSampling() {
	stopCursorCapture();

	// Use recursive setTimeout with drift compensation instead of setInterval.
	// Under CPU load setInterval bunches or skips callbacks, creating large gaps
	// in telemetry data.  This approach measures wall-clock drift each tick and
	// adjusts the next delay so samples stay close to the target interval.
	let nextExpectedMs = Date.now() + CURSOR_SAMPLE_INTERVAL_MS;

	const tick = () => {
		if (isCursorCaptureActive && !isCursorCapturePaused()) {
			sampleCursorPoint();
		}

		const now = Date.now();
		const drift = now - nextExpectedMs;
		nextExpectedMs += CURSOR_SAMPLE_INTERVAL_MS;

		// If we fell behind by more than one full interval, reset the baseline
		// so we don't try to "catch up" with a burst of rapid samples.
		if (drift > CURSOR_SAMPLE_INTERVAL_MS) {
			nextExpectedMs = now + CURSOR_SAMPLE_INTERVAL_MS;
		}

		const delay = Math.max(1, nextExpectedMs - now);
		setCursorCaptureInterval(setTimeout(tick, delay));
	};

	setCursorCaptureInterval(setTimeout(tick, CURSOR_SAMPLE_INTERVAL_MS));
}

export { CURSOR_SAMPLE_INTERVAL_MS } from "../constants";
// Re-export for consumers that use it from this module
export { getTelemetryPathForVideo } from "../utils";
