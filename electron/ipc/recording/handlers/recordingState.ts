import { BrowserWindow } from "electron";
import { showCursor } from "../../../cursorHider";
import { hideAreaRecordingBorder, showAreaRecordingBorder } from "../../../windows";
import { startWindowBoundsCapture, stopWindowBoundsCapture } from "../../cursor/bounds";
import {
	shouldStartGlobalInteractionHook,
	startInteractionCapture,
	stopInteractionCapture,
} from "../../cursor/interaction";
import { startNativeCursorMonitor, stopNativeCursorMonitor } from "../../cursor/monitor";
import {
	startPortalShareTracking,
	stopPortalShareTracking,
} from "../../cursor/portalShareTracking";
import {
	clearActiveCursorTelemetry,
	resetCursorCaptureClock,
	sampleCursorPoint,
	snapshotCursorTelemetryForPersistence,
	startCursorSampling,
	stopCursorCapture,
} from "../../cursor/telemetry";
import { startX11PointerTracking, stopX11PointerTracking } from "../../cursor/x11Pointer";
import { getSourceArea } from "../../sourceArea";
import {
	isCursorCaptureActive,
	selectedSource,
	setCursorCaptureStartTimeMs,
	setIsCursorCaptureActive,
	setLastLeftClick,
	setLinuxCursorScreenPoint,
	setPendingCursorSamples,
	windowsNativeCaptureActive,
} from "../../state";
import { agentSteps, beginAgentSteps } from "../agentSteps";
import { recordingFocus } from "../focus";
import { isLinuxPortalCaptureActive } from "../linuxPortal";
import { setRecordingZoomShortcutActive } from "../zoomShortcut";

import type { RecordingHandlerContext } from "./handlerContext";

/** Live mode follows the pointer from before a recording starts until after it ends. */
let isFollowedForLive = false;
/** Keeps what a take knows of the pointer, before that is forgotten. */
let keepForTake: () => void = () => undefined;

/** Everything that tells where the pointer is and what its buttons do. */
function startPointerSources() {
	stopInteractionCapture();
	startWindowBoundsCapture();
	startPortalShareTracking();
	if (process.platform === "linux" && shouldStartGlobalInteractionHook())
		startX11PointerTracking();
	void startNativeCursorMonitor();
	setIsCursorCaptureActive(true);
	setLinuxCursorScreenPoint(null);
}

function stopPointerSources() {
	setIsCursorCaptureActive(false);
	stopInteractionCapture();
	stopWindowBoundsCapture();
	stopPortalShareTracking();
	stopX11PointerTracking();
	stopNativeCursorMonitor();
	setLinuxCursorScreenPoint(null);
}

export function isPointerFollowedForLive() {
	return isFollowedForLive;
}

export function beforeLiveForgets(keep: () => void) {
	keepForTake = keep;
}

export function followPointerForLive(isOn: boolean) {
	if (isOn === isFollowedForLive) return;
	if (!isOn) keepForTake();
	isFollowedForLive = isOn;
	stopCursorCapture();
	clearActiveCursorTelemetry();
	resetCursorCaptureClock();
	showAreaBorder(isOn);
	if (!isOn) return stopPointerSources();
	setCursorCaptureStartTimeMs(Date.now());
	setLastLeftClick(null);
	startPointerSources();
	void startInteractionCapture();
}

/** Shows what part of the screen is in the picture, if only a part is. */
function showAreaBorder(isShown: boolean) {
	const area = isShown ? getSourceArea(selectedSource) : null;
	if (area) showAreaRecordingBorder(area);
	else hideAreaRecordingBorder();
}

function startRecordingCursorCapture(recordingStartedAtMs?: number, browser = false) {
	const now = Date.now();
	const startedAtMs =
		recordingStartedAtMs !== undefined &&
		Number.isSafeInteger(recordingStartedAtMs) &&
		recordingStartedAtMs > 0 &&
		recordingStartedAtMs <= now
			? recordingStartedAtMs
			: now;
	stopCursorCapture();
	if (!isFollowedForLive) startPointerSources();
	clearActiveCursorTelemetry();
	if (!browser) setPendingCursorSamples([]);
	setCursorCaptureStartTimeMs(startedAtMs);
	resetCursorCaptureClock();
	setLastLeftClick(null);
	sampleCursorPoint();
	startCursorSampling();
	if (!isFollowedForLive) void startInteractionCapture();
}

export function beginWindowsRecordingCursorCapture() {
	if (windowsNativeCaptureActive && !isCursorCaptureActive) startRecordingCursorCapture();
}

export function applyRecordingState(
	context: Pick<RecordingHandlerContext, "sessionLock" | "ownerRecovery">,
	recording: boolean,
	ownerId?: number,
	onRecordingStateChange?: (recording: boolean, sourceName: string) => void,
	recordingStartedAtMs?: number,
	browser = false,
) {
	const { sessionLock, ownerRecovery } = context;

	sessionLock.setRecording(ownerId, recording);
	ownerRecovery.setUserRecording(recording, ownerId);
	if (recording) {
		// Someone who presents looks at more than what is recorded, so nothing gets darker.
		if (!isFollowedForLive) void recordingFocus.start(selectedSource);
		if (
			!isLinuxPortalCaptureActive() &&
			(!windowsNativeCaptureActive || !isCursorCaptureActive)
		) {
			startRecordingCursorCapture(recordingStartedAtMs, browser);
		}
		beginAgentSteps(recordingStartedAtMs);
	} else {
		agentSteps.end();
		stopCursorCapture();
		if (!isFollowedForLive) stopPointerSources();
		showCursor();
		resetCursorCaptureClock();
		if (!browser) snapshotCursorTelemetryForPersistence();
		clearActiveCursorTelemetry();
	}

	// Live mode has the key for itself.
	setRecordingZoomShortcutActive(recording && !isFollowedForLive);
	if (!recording) recordingFocus.stop();
	const source = selectedSource || { name: "Screen" };
	showAreaBorder(recording || isFollowedForLive);
	// The recording bar knows live mode by its own name, and keeps those controls.
	const isTold = !(recording && isFollowedForLive);
	BrowserWindow.getAllWindows().forEach((window) => {
		if (isTold && !window.isDestroyed()) {
			window.webContents.send("recording-state-changed", {
				recording,
				sourceName: source.name,
			});
		}
	});

	if (onRecordingStateChange) {
		onRecordingStateChange(recording, source.name);
	}
}
