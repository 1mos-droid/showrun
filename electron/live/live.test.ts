import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveKey, LiveOrder, LiveReport, LiveStatus } from "../../src/shared/live";
import type { PlainResult } from "../ipc/plainResult";

type Handler = (event: unknown, command: unknown) => Promise<PlainResult<unknown>>;

const desk = vi.hoisted(() => ({
	handlers: new Map<string, unknown>(),
	settings: new Map<string, unknown>(),
	source: null as { id: string; name: string } | null,
	followsPointer: [] as boolean[],
	messages: [] as string[],
	broughtForward: [] as string[],
	onClosed: null as (() => void) | null,
	quiet: [] as (boolean | null)[],
	camera: { wants: [] as unknown[], shown: [] as unknown[], needsSetup: () => undefined as void },
	copied: "",
	press: null as ((key: "zoom" | "hold") => void) | null,
	markers: 0,
}));

vi.mock("electron", () => ({
	BrowserWindow: { getAllWindows: () => [] },
	dialog: {
		async showMessageBox({ message }: { message: string }) {
			desk.messages.push(message);
			return { response: 0 };
		},
	},
	clipboard: {
		writeText(text: string) {
			desk.copied = text;
		},
	},
	ipcMain: {
		handle: (channel: string, handler: unknown) => desk.handlers.set(channel, handler),
		on: (channel: string, handler: unknown) => desk.handlers.set(channel, handler),
	},
}));
vi.mock("../appSettingsStore", () => ({
	readAppSetting: (key: string) => desk.settings.get(key),
	writeAppSetting: (key: string, value: unknown) => desk.settings.set(key, value),
}));
vi.mock("../ipc/cursor/interaction", () => ({ startInteractionCapture: vi.fn() }));
vi.mock("../ipc/cursor/linuxWaylandPointer", () => ({
	isLinuxWaylandPointerCaptureAvailable: () => true,
}));
vi.mock("../ipc/cursor/portalShareTracking", () => ({
	adoptWindowShareFromFrame: vi.fn(),
	listenToClosedShare(listener: (() => void) | null) {
		desk.onClosed = listener;
	},
}));
vi.mock("../ipc/cursor/telemetry", () => ({
	isPointerKnown: () => true,
	captureRecordingZoomMarker: () => ++desk.markers > 0,
}));
vi.mock("../ipc/recording/handlers/recordingState", () => ({
	followPointerForLive: (isOn: boolean) => desk.followsPointer.push(isOn),
}));
vi.mock("../ipc/register/sources", () => ({
	bringSelectedWindowForward: async ({ name }: { name: string }) =>
		void desk.broughtForward.push(name),
}));
vi.mock("../ipc/state", () => ({
	clearPortalPicker: vi.fn(),
	consumePortalPicker: vi.fn(),
	get selectedSource() {
		return desk.source;
	},
}));
vi.mock("../ipc/utils", () => ({ getScreen: () => ({ getAllDisplays: () => [] }) }));
vi.mock("../nativeI18n", () => ({ nativeT: (key: string) => key }));
vi.mock("../trustedRenderer", () => ({ isTrustedRenderer: () => true }));
vi.mock("./hyprlandLive", () => ({ keepDrawn: vi.fn() }));
vi.mock("./livePointerSource", () => ({
	followLivePointer: () => ({
		stop: () => undefined,
		zoomPoint: () => ({ atMs: 7, cx: 0.2, cy: 0.3, interactionType: "manual-zoom" }),
	}),
}));
vi.mock("./camera", () => ({
	followCamera({ needsSetup }: { needsSetup(): void }) {
		desk.camera.needsSetup = needsSetup;
		return {
			want: async (wish: unknown) => desk.camera.wants.push(wish),
			show: (picture: unknown) => desk.camera.shown.push(picture),
		};
	},
}));
vi.mock("./cameraDevice", () => ({ cameraSetup: async () => "sudo modprobe camera" }));
vi.mock("./quiet", () => ({
	followQuiet: () => (isWanted: boolean | null) => desk.quiet.push(isWanted),
}));
vi.mock("./liveKeys", () => ({
	listenToLiveKeys(onKey: (key: LiveKey) => void, onReady: (labels: object) => void) {
		desk.press = onKey;
		onReady({ zoom: "Ctrl+Alt+Z", hold: "Ctrl+Alt+P" });
		return () => {
			desk.press = null;
		};
	},
}));

/** A Live window as far as the main process needs one. */
class StandIn {
	private readonly listeners = new Map<string, (event?: unknown) => void>();
	isShown = false;
	isGone = false;
	webContents = { id: 5, on: vi.fn(), send: vi.fn() };
	on = (event: string, listener: () => void) => this.listeners.set(event, listener);
	show() {
		this.isShown = true;
	}
	hide() {
		this.isShown = false;
	}
	/** What the desktop does when someone closes it. */
	close() {
		const preventDefault = vi.fn();
		this.listeners.get("close")?.({ preventDefault });
		if (preventDefault.mock.calls.length === 0) this.destroy();
	}
	isVisible = () => this.isShown;
	isDestroyed = () => this.isGone;
	destroy() {
		this.isGone = true;
		this.listeners.get("closed")?.();
	}
}
const opened: StandIn[] = [];
vi.mock("./liveWindow", () => ({
	LIVE_TITLE: "Showrun Live",
	createLiveWindow() {
		opened.push(new StandIn());
		return opened[opened.length - 1];
	},
}));

const { createLive } = await import("./live");

describe("live mode", () => {
	const parts = {
		obstacle: vi.fn((): string | null => null),
		showBar: vi.fn(),
		leaveBar: vi.fn(),
		isQuitting: vi.fn(() => false),
		onStatus: vi.fn(),
	};
	let live: ReturnType<typeof createLive>;

	const ask = async (channel: string, sender: unknown, command: unknown) => {
		const handler = desk.handlers.get(channel) as Handler;
		const { value, error } = await handler({ sender }, command);
		if (error !== undefined) throw new Error(error);
		return value;
	};
	const order = (command: LiveOrder) => ask("live-order", {}, command) as Promise<LiveStatus>;
	const report = (command: LiveReport) => ask("live-report", opened.at(-1)?.webContents, command);
	async function becomeReady() {
		await order({ do: "start" });
		await order({ do: "share" });
		await report({ do: "shown" });
	}
	async function goOnAir() {
		await becomeReady();
		await order({ do: "goOnAir" });
	}

	beforeEach(() => {
		vi.clearAllMocks();
		opened.length = 0;
		desk.settings.clear();
		desk.source = { id: "window:7:0", name: "Taskbook" };
		Object.assign(desk, {
			followsPointer: [],
			messages: [],
			broughtForward: [],
			quiet: [],
			camera: { wants: [], shown: [], needsSetup: () => undefined },
			copied: "",
			press: null,
			markers: 0,
		});
		parts.obstacle.mockReturnValue(null);
		live = createLive(parts);
	});

	it("goes from a choice to on air, and back to where the person was", async () => {
		expect(await order({ do: "start" })).toMatchObject({ phase: "choosing" });
		expect(parts.showBar).toHaveBeenCalledTimes(1);
		expect(opened).toHaveLength(0);
		expect(await order({ do: "share" })).toMatchObject({
			phase: "opening",
			sourceName: "Taskbook",
			shares: 1,
		});
		// Nobody sees the window before there is a picture in it.
		expect(opened[0].isShown).toBe(false);
		await report({ do: "shown" });
		expect(opened[0].isShown).toBe(true);
		expect(await order({ do: "status" })).toMatchObject({ phase: "ready" });
		expect(await order({ do: "goOnAir" })).toMatchObject({
			phase: "onAir",
			onAirSinceMs: expect.any(Number),
		});
		expect(desk.broughtForward).toEqual(["Taskbook"]);
		await order({ do: "setOptions", options: { savesTake: false } });
		expect(await order({ do: "stop" })).toMatchObject({ phase: "off", onAirSinceMs: null });
		expect(opened[0].isGone).toBe(true);
		expect(parts.leaveBar).toHaveBeenCalledTimes(1);
		expect(live.isOn()).toBe(false);
	});

	it("waits for the take without showing the window, and leaves the rest to the editor", async () => {
		await goOnAir();
		expect(await order({ do: "stop" })).toMatchObject({ phase: "off" });
		expect(opened[0]).toMatchObject({ isShown: false, isGone: false });
		expect(live.isLiveWindow(opened[0].webContents as never)).toBe(false);
		// It is over, so nothing else of it counts.
		await report({ do: "sourceGone" });
		await report({ do: "ended", opensEditor: true });
		expect(opened[0].isGone).toBe(true);
		expect(parts.leaveBar).not.toHaveBeenCalled();
		await expect(report({ do: "ended", opensEditor: true })).rejects.toThrow();
	});

	it("goes back when there is no take after all, and says why", async () => {
		await goOnAir();
		await order({ do: "stop" });
		await report({ do: "ended", opensEditor: false, problem: "The disk is full." });
		expect(parts.leaveBar).toHaveBeenCalledTimes(1);
		expect(desk.messages).toEqual(["The disk is full."]);
	});

	it("can go live again while the last take is still being saved", async () => {
		await goOnAir();
		await order({ do: "stop" });
		await goOnAir();
		expect(opened).toHaveLength(2);
		await ask("live-report", opened[0].webContents, { do: "ended", opensEditor: true });
		expect(opened.map(({ isGone }) => isGone)).toEqual([true, false]);
		expect(live.isOnAir()).toBe(true);
	});

	it("saves the take too when someone closes the window, unless Showrun quits", async () => {
		await goOnAir();
		opened[0].close();
		expect(live.isOn()).toBe(false);
		expect(opened[0].isGone).toBe(false);
		await goOnAir();
		parts.isQuitting.mockReturnValueOnce(true);
		opened[1].close();
		expect(opened[1].isGone).toBe(true);
	});

	it("tells the take when someone zooms in", async () => {
		await goOnAir();
		await report({ do: "zoomedIn" });
		expect(desk.markers).toBe(1);
	});

	it("doesn't begin while something is recorded", async () => {
		parts.obstacle.mockReturnValue("Finish the recording first.");
		await expect(order({ do: "start" })).rejects.toThrow("Finish the recording first.");
		expect(live.isOn()).toBe(false);
	});

	it("doesn't go on air before there is a picture", async () => {
		await order({ do: "start" });
		await order({ do: "share" });
		expect(await order({ do: "goOnAir" })).toMatchObject({ phase: "opening" });
	});

	it("ends when nobody chose anything, and says why when it couldn't be shown", async () => {
		await order({ do: "start" });
		await order({ do: "share" });
		await report({ do: "notShown" });
		expect(live.isOn()).toBe(false);
		expect(desk.messages).toEqual([]);
		await order({ do: "start" });
		await order({ do: "share" });
		await report({ do: "notShown", problem: "There is no picture." });
		expect(desk.messages).toEqual(["There is no picture."]);
	});

	it("keeps the window when what it shows is gone, and shows something else in it", async () => {
		await becomeReady();
		await order({ do: "goOnAir" });
		await report({
			do: "followPointer",
			share: { isMonitor: false, frame: { width: 9, height: 9 } },
		});
		expect(desk.followsPointer.at(-1)).toBe(true);
		await report({ do: "sourceGone" });
		// Otherwise nothing else could be chosen: following it counts as a recording.
		expect(desk.followsPointer.at(-1)).toBe(false);
		expect(await order({ do: "status" })).toMatchObject({ phase: "onAir", isSourceGone: true });
		expect(await order({ do: "share" })).toMatchObject({
			phase: "onAir",
			shares: 2,
			isSourceGone: false,
		});
		await report({ do: "notShown" });
		expect(await order({ do: "status" })).toMatchObject({ phase: "onAir", isSourceGone: true });
		await order({ do: "share" });
		await report({ do: "shown" });
		expect(await order({ do: "status" })).toMatchObject({ shares: 3, isSourceGone: false });
		expect(opened).toHaveLength(1);
	});

	it("hears from the desktop too that the shared window was closed", async () => {
		await becomeReady();
		expect(desk.onClosed).toBeNull();
		await report({
			do: "followPointer",
			share: { isMonitor: false, frame: { width: 9, height: 9 } },
		});
		desk.onClosed?.();
		expect(await order({ do: "status" })).toMatchObject({ phase: "ready", isSourceGone: true });
		expect(desk.onClosed).toBeNull();
	});

	it("only holds a picture that is on air", async () => {
		await becomeReady();
		expect(await order({ do: "hold", isHeld: true })).toMatchObject({ isHeld: false });
		await order({ do: "goOnAir" });
		expect(await order({ do: "hold", isHeld: true })).toMatchObject({ isHeld: true });
	});

	it("has no notifications as long as it is on, unless someone wants them", async () => {
		await becomeReady();
		await order({ do: "goOnAir" });
		expect(desk.quiet).toEqual([true]);
		await order({ do: "setOptions", options: { isQuiet: false } });
		await order({ do: "stop" });
		await order({ do: "setOptions", options: { isForObs: true } });
		expect(desk.quiet).toEqual([true, false, null]);
	});

	it.runIf(process.platform === "linux")("feeds a camera while it is on", async () => {
		await order({ do: "setOptions", options: { usesCamera: true } });
		expect(desk.camera.wants).toEqual([]);
		await becomeReady();
		await order({ do: "setOptions", options: { isForObs: true } });
		await order({ do: "setOptions", options: { savesTake: false } });
		await order({ do: "goOnAir" });
		const show = desk.handlers.get("live-picture") as (
			event: unknown,
			picture: unknown,
		) => void;
		show({ sender: {} }, "someone else's");
		show({ sender: opened[0].webContents }, "a picture");
		await order({ do: "stop" });
		expect(desk.camera.wants).toEqual([
			{ width: 1280, height: 720, isForCalls: true },
			{ width: 1920, height: 1080, isForCalls: false },
			null,
		]);
		expect(desk.camera.shown).toEqual(["a picture"]);
	});

	it.runIf(process.platform === "linux")("says how to get a camera", async () => {
		await becomeReady();
		await order({ do: "setOptions", options: { usesCamera: true } });
		desk.camera.needsSetup();
		await vi.waitFor(() => expect(desk.copied).toBe("sudo modprobe camera"));
		expect(await order({ do: "status" })).toMatchObject({ options: { usesCamera: false } });
	});

	it("tells whether a whole screen is shared", async () => {
		const follow = (isMonitor: boolean) =>
			report({ do: "followPointer", share: { isMonitor, frame: { width: 9, height: 9 } } });
		await order({ do: "start" });
		await order({ do: "share" });
		await follow(false);
		expect(await order({ do: "status" })).toMatchObject({ isWholeScreen: false });
		await follow(true);
		expect(await order({ do: "status" })).toMatchObject({ isWholeScreen: true });
		desk.source = { id: "screen:1:0", name: "Screen 1" };
		await follow(false);
		expect(await order({ do: "stop" })).toMatchObject({ isWholeScreen: false });
	});

	it("only lets someone draw boxes before anybody looks", async () => {
		const blur = () => order({ do: "blur", isBlurring: true });
		await order({ do: "start" });
		expect(await blur()).toMatchObject({ isBlurring: false });
		await order({ do: "share" });
		await report({ do: "shown" });
		expect(await blur()).toMatchObject({ isBlurring: true });
		expect(await order({ do: "goOnAir" })).toMatchObject({ isBlurring: false });
		expect(await blur()).toMatchObject({ isBlurring: false });
	});

	it("holds and zooms with keys that work everywhere, for as long as it is on", async () => {
		await order({ do: "start" });
		await order({ do: "share" });
		expect(desk.press).toBeNull();
		await report({
			do: "followPointer",
			share: { isMonitor: false, frame: { width: 9, height: 9 } },
		});
		await report({ do: "shown" });
		expect(await order({ do: "status" })).toMatchObject({ keys: { zoom: "Ctrl+Alt+Z" } });
		desk.press?.("zoom");
		expect(opened[0].webContents.send).toHaveBeenLastCalledWith("live-points", [
			expect.objectContaining({ interactionType: "manual-zoom", cx: 0.2 }),
		]);
		await order({ do: "goOnAir" });
		desk.press?.("hold");
		expect(await order({ do: "status" })).toMatchObject({ isHeld: true });
		desk.press?.("hold");
		expect(await order({ do: "status" })).toMatchObject({ isHeld: false });
		expect(await order({ do: "stop" })).toMatchObject({ keys: {} });
		expect(desk.press).toBeNull();
	});

	it("ends when the person closes the window", async () => {
		await becomeReady();
		opened[0].destroy();
		expect(live.isOn()).toBe(false);
		expect(parts.leaveBar).toHaveBeenCalledTimes(1);
	});

	it("remembers the settings", async () => {
		await order({ do: "setOptions", options: { isForObs: true } });
		expect(await order({ do: "status" })).toMatchObject({
			options: { savesTake: true, isForObs: true },
		});
		createLive(parts);
		expect(await order({ do: "status" })).toMatchObject({ options: { isForObs: true } });
	});

	it("listens to nobody but the Live window", async () => {
		await order({ do: "start" });
		await expect(report({ do: "shown" })).rejects.toThrow("Only the Live window");
		await order({ do: "share" });
		await expect(ask("live-report", {}, { do: "shown" })).rejects.toThrow(
			"Only the Live window",
		);
	});
});
