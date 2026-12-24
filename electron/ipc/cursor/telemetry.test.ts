import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CURSOR_TELEMETRY_VERSION, MAX_CURSOR_SAMPLES } from "../constants";

vi.mock(import("../constants"), async (original) => ({
	...(await original()),
	MAX_CURSOR_SAMPLES: 4,
}));

const { writeFile, rm } = vi.hoisted(() => ({
	writeFile: vi.fn(),
	rm: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({
	default: {
		writeFile,
		rm,
	},
}));

vi.mock("electron", () => ({
	app: {
		getPath: vi.fn(() => "/tmp"),
	},
}));

vi.mock("../utils", () => ({
	getTelemetryPathForVideo: vi.fn(() => "/tmp/recording.cursor.json"),
	getScreen: vi.fn(() => ({
		getCursorScreenPoint: () => ({ x: 0, y: 0 }),
		dipToScreenPoint: () => ({ x: 492, y: 346 }),
		getPrimaryDisplay: () => ({ scaleFactor: 1 }),
		getDisplayNearestPoint: () => ({ bounds: { x: 0, y: 0, width: 1, height: 1 } }),
		getAllDisplays: () => [],
	})),
}));

import {
	activeCursorSamples,
	beginPortalPicker,
	clearPortalPicker,
	consumePortalPicker,
	portalDisplayId,
	portalMonitorActive,
	portalShare,
	reservePortalPicker,
	setActiveCursorSamples,
	setCursorCaptureStartTimeMs,
	setIsCursorCaptureActive,
	setLinuxCursorScreenPoint,
	setPendingCursorSamples,
	setPortalShare,
	setPortalShareRect,
	setSelectedSource,
	setSelectedWindowBounds,
	setWindowsNativeCaptureActive,
	setWindowsWindowCaptureSize,
} from "../state";
import { getScreen } from "../utils";
import { beginLookup, endLookup } from "./lookups";
import {
	captureRecordingZoomMarker,
	clearActiveCursorTelemetry,
	getCursorCaptureElapsedMs,
	getNormalizedCursorPoint,
	isCurrentWaylandEvent,
	isWaylandPressInCapture,
	normalizeCursorTelemetrySamples,
	pauseCursorCapture,
	pauseCursorCaptureAtBoundary,
	persistPendingCursorTelemetry,
	pushCursorSample,
	recordedAreaBounds,
	releaseWaylandButton,
	resetCursorCaptureClock,
	resumeCursorCapture,
	sampleCursorPoint,
	snapshotBrowserCursor,
	snapshotCursorTelemetryForPersistence,
	writeCursorTelemetry,
} from "./telemetry";

describe("Windows window cursor coordinates", () => {
	const platform = process.platform;
	const source = { id: "window:123:0", name: "Window" };

	beforeEach(() => {
		Object.defineProperty(process, "platform", { value: "win32" });
		setSelectedSource(source);
		setSelectedWindowBounds(null);
		setWindowsNativeCaptureActive(true);
		setWindowsWindowCaptureSize({ sourceId: source.id, width: 764, height: 562 });
		setActiveCursorSamples([]);
	});

	afterEach(() => {
		Object.defineProperty(process, "platform", { value: platform });
		setSelectedSource(null);
		setSelectedWindowBounds(null);
		setWindowsNativeCaptureActive(false);
		setActiveCursorSamples([]);
	});

	it("uses the encoded frame after the source shrinks", () => {
		setSelectedWindowBounds({
			x: 112,
			y: 75,
			width: 502,
			height: 329,
			physicalOrigin: { x: 140, y: 94 },
		});
		expect(getNormalizedCursorPoint()).toEqual({ cx: 352 / 764, cy: 252 / 562 });
	});

	it("skips samples until the selected window's geometry arrives", () => {
		sampleCursorPoint();
		expect(activeCursorSamples).toEqual([]);
	});

	it("uses the fixed recording origin before and after the selected window moves", () => {
		setWindowsWindowCaptureSize({
			sourceId: source.id,
			width: 764,
			height: 562,
			physicalOrigin: { x: -100, y: 50 },
		});
		const recordedPoint = { cx: 592 / 764, cy: 296 / 562 };
		expect(getNormalizedCursorPoint()).toEqual(recordedPoint);
		setSelectedWindowBounds({
			x: 700,
			y: 500,
			width: 300,
			height: 200,
			physicalOrigin: { x: 700, y: 500 },
		});
		expect(getNormalizedCursorPoint()).toEqual(recordedPoint);
	});
});

describe("the pointer on X11", () => {
	const platform = process.platform;
	const left = { id: 2, scaleFactor: 1.25, bounds: { x: -1536, y: 0, width: 1536, height: 864 } };
	const restingAt = (x: number, y: number) =>
		setLinuxCursorScreenPoint({ x, y, space: "x11-root", updatedAt: Date.now() - 60_000 });

	beforeEach(() => {
		vi.stubEnv("XDG_SESSION_TYPE", "x11");
		Object.defineProperty(process, "platform", { value: "linux" });
		vi.mocked(getScreen).mockReturnValue({
			// Where one of Showrun's own windows last saw it.
			getCursorScreenPoint: () => ({ x: 11, y: 22 }),
			// The left display is 1920 pixels wide, and the X screen starts at its left edge.
			screenToDipPoint: ({ x, y }: { x: number; y: number }) => ({
				x: (x - 1920) / 1.25,
				y: y / 1.25,
			}),
			getPrimaryDisplay: () => ({ scaleFactor: 2 }),
			getAllDisplays: () => [left],
			getDisplayNearestPoint: () => left,
		} as unknown as ReturnType<typeof getScreen>);
		setActiveCursorSamples([]);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.mocked(getScreen).mockReset();
		Object.defineProperty(process, "platform", { value: platform });
		setSelectedSource(null);
		setSelectedWindowBounds(null);
		setLinuxCursorScreenPoint(null);
		setActiveCursorSamples([]);
		endLookup("pointer");
		endLookup("window");
	});

	it("comes from the X server on a recorded screen, however long it rests", () => {
		setSelectedSource({ id: "screen:1:0", name: "Left display", display_id: "2" });
		restingAt(960, 540);
		expect(getNormalizedCursorPoint()).toEqual({ cx: 0.5, cy: 0.5 });
		restingAt(480, 270);
		expect(getNormalizedCursorPoint()).toEqual({ cx: 0.25, cy: 0.25 });
	});

	it("is placed in a window in pixels, whatever the scale of its display", () => {
		setSelectedSource({ id: "window:7:0", name: "Document" });
		setSelectedWindowBounds({ x: 100, y: 200, width: 1000, height: 500 });
		restingAt(350, 300);
		expect(getNormalizedCursorPoint()).toEqual({ cx: 0.25, cy: 0.2 });
	});

	it("isn't saved before its place and the window's place are known", () => {
		const clock = vi.spyOn(Date, "now").mockReturnValue(5000);
		try {
			setSelectedSource({ id: "window:7:0", name: "Document" });
			beginLookup("pointer");
			beginLookup("window");
			sampleCursorPoint();
			restingAt(350, 300);
			endLookup("pointer");
			sampleCursorPoint();
			expect(activeCursorSamples).toEqual([]);
			// A zoom that is asked for in the meantime still counts.
			setIsCursorCaptureActive(true);
			expect(captureRecordingZoomMarker()).toBe(true);
			setSelectedWindowBounds({ x: 100, y: 200, width: 1000, height: 500 });
			endLookup("window");
			sampleCursorPoint();
			expect(activeCursorSamples).toMatchObject([{ cx: 0.25, cy: 0.2 }]);
			// Some systems never tell. A second later the recorder goes on without it.
			beginLookup("window");
			clock.mockReturnValue(6000);
			sampleCursorPoint();
			expect(activeCursorSamples).toHaveLength(2);
		} finally {
			setIsCursorCaptureActive(false);
			clearActiveCursorTelemetry();
			clock.mockRestore();
		}
	});
});

function setPortalDisplayId(id: string | null) {
	reservePortalPicker(1);
	beginPortalPicker(1)?.(id);
	consumePortalPicker(1, true, null);
}
it("binds the monitor only to the latest picker for the reserved HUD", () => {
	try {
		reservePortalPicker(1);
		expect(beginPortalPicker(2)).toBeUndefined();
		const late = beginPortalPicker(1);
		beginPortalPicker(1)?.("2");
		late?.("1");
		consumePortalPicker(1, true, null);
		expect(portalMonitorActive).toBe(true);
		expect(portalDisplayId).toBe("2");
		late?.("1");
		expect(portalDisplayId).toBe("2");
		reservePortalPicker(1);
		beginPortalPicker(1)?.("3");
		consumePortalPicker(1, false, null);
		expect(portalMonitorActive).toBe(false);
		expect(portalDisplayId).toBeNull();
		// A stream labelled as a window counts when its first frame is the
		// picked display's size, and only then.
		reservePortalPicker(1);
		beginPortalPicker(1)?.("3");
		consumePortalPicker(1, false, "3");
		expect(portalMonitorActive).toBe(true);
		expect(portalDisplayId).toBe("3");
		reservePortalPicker(1);
		beginPortalPicker(1)?.("3");
		consumePortalPicker(1, false, "2");
		expect(portalMonitorActive).toBe(false);
		expect(portalDisplayId).toBeNull();
	} finally {
		clearPortalPicker();
	}
});
it("disables tracking on a second successful picker request or an unknown display", () => {
	try {
		reservePortalPicker(7);
		beginPortalPicker(7)?.("1");
		beginPortalPicker(7)?.("2");
		consumePortalPicker(7, true, null);
		expect(portalMonitorActive).toBe(false);
		reservePortalPicker(7);
		beginPortalPicker(7)?.(null);
		consumePortalPicker(7, true, null);
		expect(portalMonitorActive).toBe(false);
	} finally {
		clearPortalPicker();
	}
});
it("uses the Wayland compositor cursor, already in DIP, for a whole display", () => {
	const platform = process.platform;
	Object.defineProperty(process, "platform", { value: "linux" });
	setSelectedSource({ id: "screen:1:0", name: "Display", display_id: "1" });
	setLinuxCursorScreenPoint({ x: 683, y: 192, space: "dip", updatedAt: Date.now() });
	const display = { id: 1, bounds: { x: 0, y: 0, width: 1366, height: 768 } };
	vi.mocked(getScreen).mockReturnValue({
		// Electron reports the origin on Wayland whenever the pointer is outside its windows.
		getCursorScreenPoint: () => ({ x: 0, y: 0 }),
		getPrimaryDisplay: () => ({ scaleFactor: 1 }),
		getAllDisplays: () => [display],
	} as unknown as ReturnType<typeof getScreen>);
	try {
		expect(getNormalizedCursorPoint()).toEqual({ cx: 0.5, cy: 0.25 });
		expect(isWaylandPressInCapture()).toBe(true);
		setLinuxCursorScreenPoint({ x: 1366, y: 192, space: "dip", updatedAt: Date.now() });
		expect(isWaylandPressInCapture()).toBe(false);
		setSelectedSource({ id: "screen:linux-portal", name: "Portal" });
		vi.stubEnv("HYPRLAND_INSTANCE_SIGNATURE", "test");
		vi.stubEnv("XDG_SESSION_TYPE", "wayland");
		vi.mocked(getScreen).mockReturnValue({
			getAllDisplays: () => [
				display,
				{ id: 2, bounds: { x: 1366, y: 0, width: 800, height: 600 } },
			],
		} as unknown as ReturnType<typeof getScreen>);
		expect(isWaylandPressInCapture()).toBe(false);
		expect(getNormalizedCursorPoint()).toBeNull();
		setPortalDisplayId("1");
		expect(isWaylandPressInCapture()).toBe(false);
		expect(getNormalizedCursorPoint()).toBeNull();
		setPortalDisplayId("2");
		expect(isWaylandPressInCapture()).toBe(true);
		expect(getNormalizedCursorPoint()).toEqual({ cx: 0, cy: 0.32 });
		setLinuxCursorScreenPoint(null);
		const count = activeCursorSamples.length;
		sampleCursorPoint();
		expect(activeCursorSamples).toHaveLength(count);
		setLinuxCursorScreenPoint({ x: 1366, y: 192, space: "dip", updatedAt: Date.now() });
		setPortalDisplayId(null);
		expect(isWaylandPressInCapture()).toBe(false);
		expect(getNormalizedCursorPoint()).toBeNull();
	} finally {
		vi.unstubAllEnvs();
		vi.mocked(getScreen).mockReset();
		Object.defineProperty(process, "platform", { value: platform });
		setSelectedSource(null);
		setLinuxCursorScreenPoint(null);
	}
});

describe("cursor telemetry pause clock", () => {
	beforeEach(() => {
		writeFile.mockReset();
		rm.mockReset();
		setCursorCaptureStartTimeMs(1_000);
		clearActiveCursorTelemetry();
		setPendingCursorSamples([]);
		resetCursorCaptureClock();
	});

	it("keeps the next recording's clicks when a previous save finishes late", async () => {
		let finish!: () => void;
		writeFile.mockReturnValueOnce(
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
		);
		setPendingCursorSamples([{ timeMs: 10, cx: 0.1, cy: 0.2, interactionType: "click" }]);
		const first = persistPendingCursorTelemetry("/tmp/first.mp4");
		const next = [{ timeMs: 20, cx: 0.7, cy: 0.8, interactionType: "click" as const }];
		setPendingCursorSamples(next);
		finish();
		await first;
		await persistPendingCursorTelemetry("/tmp/second.mp4");
		expect(writeFile).toHaveBeenCalledTimes(2);
		expect(JSON.parse(writeFile.mock.calls[1][1]).samples).toEqual(next);
	});
	it("uses the press location when the Wayland release has no coordinates", () => {
		pushCursorSample(0.25, 0.75, 100, "click", undefined, 1);
		releaseWaylandButton(1, 1250);
		expect(activeCursorSamples.at(-1)).toMatchObject({
			cx: 0.25,
			cy: 0.75,
			timeMs: 250,
			interactionType: "mouseup",
		});
	});
	it("seals a held button at stop without sharing samples with the next recording", () => {
		pushCursorSample(0.1, 0.2, 10, "click", undefined, 1);
		const clock = vi.spyOn(Date, "now").mockReturnValue(1200);
		try {
			const batch = snapshotBrowserCursor();
			clearActiveCursorTelemetry();
			pushCursorSample(0.8, 0.9, 1, "move");
			expect(batch.map((point) => [point.interactionType, point.timeMs])).toEqual([
				["click", 10],
				["mouseup", 200],
			]);
		} finally {
			clock.mockRestore();
		}
	});
	it("drops evdev presses queued before resume", () => {
		pauseCursorCapture(1200);
		resumeCursorCapture(1700);
		expect(isCurrentWaylandEvent(1600)).toBe(false);
		expect(isCurrentWaylandEvent(1701)).toBe(true);
	});
	it("subtracts paused time from elapsed cursor timestamps", () => {
		expect(getCursorCaptureElapsedMs(1_120)).toBe(120);

		pauseCursorCapture(1_200);
		expect(getCursorCaptureElapsedMs(1_450)).toBe(200);

		resumeCursorCapture(1_700);
		expect(getCursorCaptureElapsedMs(1_900)).toBe(400);
	});

	it("retains zoom markers through pointer eviction, repeated snapshots and sidecar normalization", async () => {
		setIsCursorCaptureActive(false);
		expect(captureRecordingZoomMarker(1_050)).toBe(false);
		setIsCursorCaptureActive(true);
		try {
			expect(captureRecordingZoomMarker(1_100)).toBe(true);
			expect(captureRecordingZoomMarker(1_210)).toBe(true);
			pauseCursorCaptureAtBoundary(1_200);
			expect(captureRecordingZoomMarker(1_300)).toBe(false);
			resumeCursorCapture(1_500);
			for (let i = 0; i <= MAX_CURSOR_SAMPLES; i++) {
				pushCursorSample(0.5, 0.5, 210 + i);
			}
			expect(activeCursorSamples).toHaveLength(MAX_CURSOR_SAMPLES);
			snapshotCursorTelemetryForPersistence();
			// A marker may share a timestamp with the most recent pointer sample.
			expect(captureRecordingZoomMarker(1_510 + MAX_CURSOR_SAMPLES)).toBe(true);
			expect(captureRecordingZoomMarker(1_750)).toBe(true);
			snapshotCursorTelemetryForPersistence();
			clearActiveCursorTelemetry();
			snapshotCursorTelemetryForPersistence();
			await persistPendingCursorTelemetry("/tmp/recording.mp4");
			const saved = JSON.parse(writeFile.mock.calls[0][1]);
			const normalized = normalizeCursorTelemetrySamples(saved);
			expect(
				normalized.filter((sample) => sample.interactionType !== "manual-zoom"),
			).toHaveLength(MAX_CURSOR_SAMPLES);
			expect(
				normalized.filter((sample) => sample.interactionType === "manual-zoom"),
			).toMatchObject([
				{ timeMs: 100, interactionType: "manual-zoom" },
				{ timeMs: 210 + MAX_CURSOR_SAMPLES, interactionType: "manual-zoom" },
				{ timeMs: 450, interactionType: "manual-zoom" },
			]);
			expect(normalized.map((sample) => sample.timeMs)).toEqual(
				saved.samples.map((sample: { timeMs: number }) => sample.timeMs),
			);
		} finally {
			setIsCursorCaptureActive(false);
		}
	});

	it("ignores duplicate pause or resume transitions", () => {
		pauseCursorCapture(1_150);
		pauseCursorCapture(1_250);
		resumeCursorCapture(1_500);
		resumeCursorCapture(1_650);

		expect(getCursorCaptureElapsedMs(1_900)).toBe(550);
	});

	it("drops cursor samples captured after the renderer pause boundary", () => {
		pushCursorSample(0.1, 0.1, 120, "move");
		pushCursorSample(0.2, 0.2, 205, "move");
		pushCursorSample(0.3, 0.3, 260, "move");

		pauseCursorCaptureAtBoundary(1_200);

		expect(getCursorCaptureElapsedMs(1_500)).toBe(200);
		expect(activeCursorSamples.map((sample) => sample.timeMs)).toEqual([120]);

		resumeCursorCapture(1_700);
		expect(getCursorCaptureElapsedMs(1_900)).toBe(400);
	});

	it("normalizes cursor telemetry samples before persisting them", async () => {
		const samples = normalizeCursorTelemetrySamples([
			{ timeMs: 30, cx: 2, cy: -1, interactionType: "click", cursorType: "pointer" },
			{ timeMs: -10, cx: Number.NaN, cy: 0.2, interactionType: "drag", cursorType: "ibeam" },
			{ timeMs: 10, cx: 0.25, cy: 0.75, interactionType: "move", cursorType: "text" },
		]);

		expect(samples).toEqual([
			{ timeMs: 0, cx: 0.5, cy: 0.2, interactionType: undefined, cursorType: undefined },
			{ timeMs: 10, cx: 0.25, cy: 0.75, interactionType: "move", cursorType: "text" },
			{ timeMs: 30, cx: 1, cy: 0, interactionType: "click", cursorType: "pointer" },
		]);

		await writeCursorTelemetry("/tmp/recording.mp4", samples);

		expect(writeFile).toHaveBeenCalledWith(
			"/tmp/recording.cursor.json",
			JSON.stringify({ version: CURSOR_TELEMETRY_VERSION, samples }),
			"utf-8",
		);
		expect(rm).not.toHaveBeenCalled();
	});

	it("removes the sidecar when saving an empty cursor telemetry payload", async () => {
		await writeCursorTelemetry("/tmp/recording.mp4", []);

		expect(rm).toHaveBeenCalledWith("/tmp/recording.cursor.json", { force: true });
		expect(writeFile).not.toHaveBeenCalled();
	});

	it("preserves button identity through persistence and rejects invalid button values", async () => {
		pushCursorSample(0.2, 0.3, 100, "right-click", "arrow", 2);
		pushCursorSample(0.8, 0.6, 2000, "mouseup", "arrow", 2);
		await writeCursorTelemetry("/tmp/recording.mp4", activeCursorSamples);
		const saved = JSON.parse(writeFile.mock.calls[0][1]);
		expect(saved.samples.map((sample: { mouseButton: number }) => sample.mouseButton)).toEqual([
			2, 2,
		]);
		expect(
			normalizeCursorTelemetrySamples([{ timeMs: 0, cx: 0, cy: 0, mouseButton: 99 }])[0]
				.mouseButton,
		).toBeUndefined();
	});

	it("releases held buttons at pause so mouseup during the pause cannot leave a stuck effect", () => {
		pushCursorSample(0.1, 0.2, 100, "click", "arrow", 1);
		pauseCursorCaptureAtBoundary(1500);
		expect(activeCursorSamples.at(-1)).toMatchObject({
			timeMs: 500,
			interactionType: "mouseup",
			mouseButton: 1,
		});
	});
});

it("preserves Wayland cursor visibility transitions through the sidecar reader", () => {
	const samples = normalizeCursorTelemetrySamples({
		version: CURSOR_TELEMETRY_VERSION,
		samples: [
			{ timeMs: 0, cx: 0.2, cy: 0.3, cursorVisible: true },
			{ timeMs: 100, cx: 0.2, cy: 0.3, cursorVisible: false },
			{ timeMs: 150, cx: 0.2, cy: 0.3, cursorVisible: "true", interactionType: "mouseup" },
			{ timeMs: 200, cx: 0.5, cy: 0.6, cursorVisible: true },
		],
	});
	expect(samples.map(({ cursorVisible }) => cursorVisible)).toEqual([
		true,
		false,
		undefined,
		true,
	]);
	expect(samples[2]).toMatchObject({ interactionType: "mouseup" });
});

it("retains cursor visibility edges beyond the ordinary telemetry limit", () => {
	const position = { cx: 0.25, cy: 0.5 };
	const ordinary = Array.from({ length: MAX_CURSOR_SAMPLES + 1 }, (_, timeMs) => ({
		...position,
		timeMs: timeMs + 1,
	}));
	const hide = { ...position, timeMs: MAX_CURSOR_SAMPLES + 2, cursorVisible: false };
	const show = { ...position, timeMs: MAX_CURSOR_SAMPLES + 3, cursorVisible: true };
	const marker = {
		...position,
		timeMs: MAX_CURSOR_SAMPLES + 4,
		interactionType: "manual-zoom",
	};
	const samples = normalizeCursorTelemetrySamples([
		{ ...position, timeMs: 0, cursorVisible: true },
		...ordinary,
		hide,
		show,
		marker,
	]);
	expect(samples.map((sample) => sample.timeMs)).toEqual([
		0,
		...ordinary.slice(0, MAX_CURSOR_SAMPLES).map((sample) => sample.timeMs),
		hide.timeMs,
		show.timeMs,
		marker.timeMs,
	]);
	expect(samples.slice(-3)).toMatchObject([hide, show, marker]);
});

it("follows the pointer inside a shared Hyprland window or region, whatever was picked", () => {
	const platform = process.platform;
	Object.defineProperty(process, "platform", { value: "linux" });
	vi.stubEnv("HYPRLAND_INSTANCE_SIGNATURE", "test");
	vi.stubEnv("XDG_SESSION_TYPE", "wayland");
	// No Electron display matches: a window share never uses one.
	vi.mocked(getScreen).mockReturnValue({
		getCursorScreenPoint: () => ({ x: 0, y: 0 }),
		getPrimaryDisplay: () => ({ scaleFactor: 1 }),
		getAllDisplays: () => [],
	} as unknown as ReturnType<typeof getScreen>);
	try {
		setSelectedSource({ id: "screen:linux-portal", name: "Portal" });
		setPortalShare({ kind: "window", address: "0x5a" });
		setLinuxCursorScreenPoint({ x: 1500, y: 300, space: "dip", updatedAt: Date.now() });
		// Until Hyprland reports where the window is, nothing is recorded.
		expect(getNormalizedCursorPoint()).toBeNull();
		expect(isWaylandPressInCapture()).toBe(false);
		// A window on the second monitor, 800 × 600 at x 1366.
		setPortalShareRect({ x: 1366, y: 100, width: 800, height: 600 });
		expect(isWaylandPressInCapture()).toBe(true);
		expect(getNormalizedCursorPoint()).toEqual({ cx: 134 / 800, cy: 200 / 600 });
		const count = activeCursorSamples.length;
		sampleCursorPoint();
		expect(activeCursorSamples).toHaveLength(count + 1);
		// Pointer outside the window: no sample, and its clicks do not count.
		setLinuxCursorScreenPoint({ x: 100, y: 300, space: "dip", updatedAt: Date.now() });
		expect(isWaylandPressInCapture()).toBe(false);
		expect(getNormalizedCursorPoint()).toBeNull();
		// The window moved under the pointer, which now counts again.
		setLinuxCursorScreenPoint({ x: 100, y: 150, space: "dip", updatedAt: Date.now() });
		setPortalShareRect({ x: 0, y: 0, width: 400, height: 300 });
		expect(getNormalizedCursorPoint()).toEqual({ cx: 0.25, cy: 0.5 });
	} finally {
		vi.unstubAllEnvs();
		vi.mocked(getScreen).mockReset();
		Object.defineProperty(process, "platform", { value: platform });
		setSelectedSource(null);
		setLinuxCursorScreenPoint(null);
	}
});

it("binds a picker share to the recording like a monitor", () => {
	try {
		reservePortalPicker(4);
		beginPortalPicker(4)?.(null, {
			kind: "region",
			monitor: "DP-1",
			x: 10,
			y: 20,
			width: 300,
			height: 200,
		});
		consumePortalPicker(4, false, null);
		expect(portalShare).toEqual({
			kind: "region",
			monitor: "DP-1",
			x: 10,
			y: 20,
			width: 300,
			height: 200,
		});
		expect(portalMonitorActive).toBe(false);
		// A different recorder cannot take it.
		reservePortalPicker(4);
		beginPortalPicker(4)?.(null, { kind: "screen", monitor: "DP-1" });
		consumePortalPicker(5, false, null);
		expect(portalShare).toBeNull();
	} finally {
		clearPortalPicker();
	}
});

describe("the part of the desktop being recorded", () => {
	const platform = process.platform;
	beforeEach(() => {
		Object.defineProperty(process, "platform", { value: "linux" });
		vi.mocked(getScreen).mockReturnValue({
			getPrimaryDisplay: () => ({ scaleFactor: 1 }),
			getDisplayNearestPoint: () => ({ scaleFactor: 1 }),
			getAllDisplays: () => [{ id: 2, bounds: { x: 1920, y: 0, width: 1000, height: 500 } }],
		} as unknown as ReturnType<typeof getScreen>);
	});
	afterEach(() => {
		Object.defineProperty(process, "platform", { value: platform });
		vi.mocked(getScreen).mockReset();
		setSelectedSource(null);
		setSelectedWindowBounds(null);
	});

	it("follows a recorded window", () => {
		setSelectedSource({ id: "window:7:0", name: "Notes" });
		expect(recordedAreaBounds()).toBeNull();
		setSelectedWindowBounds({ x: 100, y: 50, width: 400, height: 300 });
		expect(recordedAreaBounds()).toEqual({ x: 100, y: 50, width: 400, height: 300 });
	});

	it("is a recorded area, not the whole display", () => {
		setSelectedSource({
			id: "area:1",
			name: "Area",
			display_id: "2",
			area: { x: 2020, y: 100, width: 200, height: 100 },
		});
		expect(recordedAreaBounds()).toEqual({ x: 2020, y: 100, width: 200, height: 100 });
	});

	it("is the recorded display", () => {
		setSelectedSource({ id: "screen:2:0", name: "Right", display_id: "2" });
		expect(recordedAreaBounds()).toEqual({ x: 1920, y: 0, width: 1000, height: 500 });
	});

	it("turns the pixels of Windows' own window recorder into desktop points", () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		vi.mocked(getScreen).mockReturnValue({
			screenToDipPoint: ({ x, y }: { x: number; y: number }) => ({ x: x / 1.5, y: y / 1.5 }),
		} as unknown as ReturnType<typeof getScreen>);
		setSelectedSource({ id: "window:7:0", name: "Notes" });
		setWindowsNativeCaptureActive(true);
		setWindowsWindowCaptureSize({
			sourceId: "window:7:0",
			width: 600,
			height: 450,
			physicalOrigin: { x: 150, y: 75 },
		});
		try {
			expect(recordedAreaBounds()).toEqual({ x: 100, y: 50, width: 400, height: 300 });
		} finally {
			setWindowsNativeCaptureActive(false);
			setWindowsWindowCaptureSize(null);
		}
	});
});
