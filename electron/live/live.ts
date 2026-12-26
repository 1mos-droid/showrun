import { BrowserWindow, clipboard, dialog, ipcMain } from "electron";
import {
	LIVE_OFF,
	LIVE_SIZE,
	type LiveKey,
	type LiveOptions,
	type LiveOrder,
	type LiveReport,
	type LiveSetup,
	type LiveShare,
	type LiveStatus,
} from "../../src/shared/live";
import { readAppSetting, writeAppSetting } from "../appSettingsStore";
import { startInteractionCapture } from "../ipc/cursor/interaction";
import { isLinuxWaylandPointerCaptureAvailable } from "../ipc/cursor/linuxWaylandPointer";
import { adoptWindowShareFromFrame, listenToClosedShare } from "../ipc/cursor/portalShareTracking";
import { captureRecordingZoomMarker, isPointerKnown } from "../ipc/cursor/telemetry";
import { plainResult } from "../ipc/plainResult";
import { followPointerForLive } from "../ipc/recording/handlers/recordingState";
import {
	findPortalDisplayForFrame,
	isLikelyLinuxWaylandSession,
	LINUX_PORTAL_SCREEN_SOURCE_ID,
} from "../ipc/register/sourceMapping";
import { bringSelectedWindowForward } from "../ipc/register/sources";
import { clearPortalPicker, consumePortalPicker, selectedSource } from "../ipc/state";
import { getScreen } from "../ipc/utils";
import { nativeT } from "../nativeI18n";
import { isTrustedRenderer } from "../trustedRenderer";
import { followCamera } from "./camera";
import { cameraSetup } from "./cameraDevice";
import { keepDrawn } from "./hyprlandLive";
import { listenToLiveKeys } from "./liveKeys";
import { followLivePointer } from "./livePointerSource";
import { createLiveWindow, LIVE_TITLE } from "./liveWindow";
import { followQuiet } from "./quiet";

// Live mode, seen from the main process: how far it is, the Live window, and
// what that window can't know by itself, such as where the pointer is.

const OPTIONS_SETTING = "showrun.live";

/** Enough for calls, which show it smaller anyway. A stream shows every dot. */
const CAMERA_SIZE = { forCalls: { width: 1280, height: 720 }, forObs: LIVE_SIZE };

export type LiveParts = {
	/** What stands in the way of going live now, in words for the person. */
	obstacle(): string | null;
	/** Brings up the recording bar, which live mode is controlled with. */
	showBar(): void;
	/** Back to where the person was before. */
	leaveBar(): void;
	/** Everything closes, so nothing may hold that up. */
	isQuitting(): boolean;
	onStatus(status: LiveStatus): void;
};

function savedOptions(): LiveOptions {
	const saved = readAppSetting(OPTIONS_SETTING) as Partial<LiveOptions> | undefined;
	const options = { ...LIVE_OFF.options };
	for (const name of Object.keys(options) as (keyof LiveOptions)[])
		if (typeof saved?.[name] === "boolean") options[name] = saved[name];
	return options;
}

const usesHyprland = () =>
	process.platform === "linux" && Boolean(process.env.HYPRLAND_INSTANCE_SIGNATURE);

/**
 * Chromium puts the system's pointer into every picture that it takes itself,
 * whatever it is asked for. A second one would only chase it. The portal of a
 * Wayland desktop does leave it out.
 */
const drawsPointer = () =>
	process.platform === "linux" &&
	isLikelyLinuxWaylandSession(process.env) &&
	isLinuxWaylandPointerCaptureAvailable();

export function createLive(parts: LiveParts) {
	const offersCamera = process.platform === "linux";
	let status: LiveStatus = { ...LIVE_OFF, options: savedOptions(), offersCamera };
	let window: BrowserWindow | null = null;
	/** Live windows that nobody sees any more, while they save what was recorded. */
	const saving = new Set<BrowserWindow>();
	let isCheck = false;
	let pointer: ReturnType<typeof followLivePointer> | undefined;
	let stopKeys: (() => void) | undefined;
	const camera = followCamera({
		tell: (camera) => change({ camera }),
		needsSetup: () => void explainCamera(),
		failed(problem, { name, isBusy }) {
			console.error("The camera ended:", problem);
			setOptions({ usesCamera: false });
			void dialog.showMessageBox({
				type: "error",
				title: "Showrun",
				message: isBusy ? nativeT("cameraBusy", { name }) : nativeT("cameraEnded"),
				detail: problem,
			});
		},
	});
	const wantQuiet = followQuiet((notifications) => change({ notifications }));

	function change(changes: Partial<LiveStatus>) {
		status = { ...status, ...changes };
		for (const each of BrowserWindow.getAllWindows())
			if (!each.isDestroyed()) each.webContents.send("live-status", status);
		parts.onStatus(status);
		return status;
	}

	function forgetPointer() {
		pointer?.stop();
		pointer = undefined;
		listenToClosedShare(null);
		followPointerForLive(false);
	}

	/** The Live window stays, so nobody has to share it in the call again. */
	function loseSource() {
		forgetPointer();
		change({ isSourceGone: true, isBlurring: false });
	}

	function followPointer(owner: BrowserWindow, { isMonitor, frame }: LiveShare) {
		forgetPointer();
		if (process.platform === "linux") {
			consumePortalPicker(
				owner.webContents.id,
				isMonitor,
				findPortalDisplayForFrame(frame, getScreen().getAllDisplays()),
			);
		}
		change({ isWholeScreen: isMonitor || Boolean(selectedSource?.id?.startsWith("screen:")) });
		// Not every version of Hyprland's portal says that a window was closed.
		listenToClosedShare(loseSource);
		followPointerForLive(true);
		if (usesHyprland()) adoptWindowShareFromFrame(frame, () => void startInteractionCapture());
		pointer = followLivePointer((points) => {
			if (!owner.isDestroyed() && isPointerKnown())
				owner.webContents.send("live-points", points);
		});
		return isPointerKnown();
	}

	function wantCamera() {
		const { usesCamera, isForObs } = status.options;
		const isOn = status.phase === "ready" || status.phase === "onAir";
		const size = isForObs ? CAMERA_SIZE.forObs : CAMERA_SIZE.forCalls;
		void camera.want(
			isOn && offersCamera && usesCamera ? { ...size, isForCalls: !isForObs } : null,
		);
	}

	async function explainCamera() {
		setOptions({ usesCamera: false });
		const commands = await cameraSetup();
		const { response } = await dialog.showMessageBox({
			type: "info",
			title: "Showrun",
			message: nativeT("cameraSetup"),
			detail: `${nativeT("cameraSetupAbout")}\n\n${commands}`,
			buttons: [nativeT("copyCommands"), nativeT("close")],
			cancelId: 1,
		});
		if (response === 0) clipboard.writeText(commands);
	}

	function setOptions(changes: Partial<LiveOptions>) {
		const before = status.options;
		const options = { ...before, ...changes };
		writeAppSetting(OPTIONS_SETTING, options);
		change({ options });
		if (status.phase !== "ready" && status.phase !== "onAir") return;
		if (options.isQuiet !== before.isQuiet) wantQuiet(options.isQuiet);
		if (options.usesCamera !== before.usesCamera || options.isForObs !== before.isForObs)
			wantCamera();
	}

	function press(key: LiveKey) {
		if (key === "hold") carryOut({ do: "hold", isHeld: !status.isHeld });
		// Without a known pointer, this is the middle.
		else if (pointer) window?.webContents.send("live-points", [pointer.zoomPoint()]);
	}

	/** Opens the Live window for what is chosen, or has it show that instead. */
	function share(options: { isCheck?: boolean } = {}) {
		const isPortal = selectedSource?.id === LINUX_PORTAL_SCREEN_SOURCE_ID;
		change({
			phase: status.phase === "onAir" || status.phase === "ready" ? status.phase : "opening",
			sourceName: isPortal ? "" : (selectedSource?.name ?? ""),
			shares: status.shares + 1,
			isSourceGone: false,
		});
		if (window) return window;
		isCheck = options.isCheck ?? false;
		const opened = createLiveWindow();
		window = opened;
		// Closed by the person, it ends the same way as with the bar.
		opened.on("close", (event) => {
			if (window !== opened || !isTaken() || parts.isQuitting()) return;
			event.preventDefault();
			stop();
		});
		opened.on("closed", () => {
			saving.delete(opened);
			if (window === opened) stop();
		});
		opened.webContents.on("render-process-gone", () => {
			if (saving.has(opened)) opened.destroy();
			else stop(nativeT("liveEnded"));
		});
		return opened;
	}

	/** What is live is also recorded, for the editor. */
	const isTaken = () => status.phase === "onAir" && status.options.savesTake && !isCheck;

	function show(problem: string) {
		void dialog.showMessageBox({ type: "error", title: "Showrun", message: problem });
	}

	function stop(problem?: string) {
		if (status.phase === "off") return status;
		const closing = window;
		const isSaving = isTaken() && !problem && closing !== null && !closing.isDestroyed();
		window = null;
		stopKeys?.();
		stopKeys = undefined;
		wantQuiet(null);
		void camera.want(null);
		forgetPointer();
		clearPortalPicker();
		if (isSaving) {
			closing.hide();
			saving.add(closing);
		}
		change({ ...LIVE_OFF, options: status.options, offersCamera });
		// It says so when it is done, and until then the bar stays.
		if (isSaving) return status;
		if (!closing?.isDestroyed()) closing?.destroy();
		if (!isCheck) parts.leaveBar();
		if (problem) {
			if (isCheck) console.error(problem);
			else show(problem);
		}
		return status;
	}

	function carryOut(order: LiveOrder): LiveStatus {
		switch (order.do) {
			case "status":
				return status;
			case "start": {
				const obstacle = parts.obstacle();
				if (obstacle) throw new Error(obstacle);
				if (status.phase === "off") change({ phase: "choosing" });
				parts.showBar();
				return status;
			}
			case "share":
				if (status.phase !== "off") share();
				return status;
			case "goOnAir":
				if (status.phase !== "ready") return status;
				// The Live window covered it so far.
				if (selectedSource) void bringSelectedWindowForward(selectedSource);
				return change({ phase: "onAir", onAirSinceMs: Date.now(), isBlurring: false });
			case "hold":
				return status.phase === "onAir" ? change({ isHeld: order.isHeld }) : status;
			case "blur":
				if (status.phase !== "ready" || status.isSourceGone) return status;
				// It is the Live window where the boxes are drawn.
				if (order.isBlurring) window?.show();
				return change({ isBlurring: order.isBlurring });
			case "setOptions":
				setOptions(order.options);
				return status;
			case "stop":
				return stop();
		}
	}

	function hear(owner: BrowserWindow, report: LiveReport) {
		switch (report.do) {
			case "ended":
				if (!saving.has(owner)) return;
				if (!report.opensEditor) parts.leaveBar();
				if (report.problem) show(report.problem);
				owner.destroy();
				return;
			case "zoomedIn":
				captureRecordingZoomMarker();
				return;
			case "setup":
				return {
					drawsPointer: drawsPointer(),
					mayMissPointer: process.platform === "win32",
					isCheck,
				} satisfies LiveSetup;
			case "followPointer":
				return followPointer(owner, report.share);
			case "shown":
				if (status.phase === "opening") change({ phase: "ready" });
				if (!isCheck && !stopKeys) {
					stopKeys = listenToLiveKeys(press, (keys) => change({ keys }));
					wantQuiet(status.options.isQuiet);
					wantCamera();
				}
				if (owner.isVisible()) return;
				owner.show();
				// Out of sight, Hyprland would stop drawing it. The check tries that too.
				if (usesHyprland() && !isCheck) void keepDrawn(LIVE_TITLE);
				return;
			case "sourceGone":
			case "notShown":
				if (status.phase === "opening")
					stop(report.do === "notShown" ? report.problem : undefined);
				else loseSource();
				return;
		}
	}

	ipcMain.handle("live-order", (event, order: LiveOrder) =>
		plainResult(() => {
			if (!isTrustedRenderer(event)) throw new Error("Only Showrun can ask this.");
			return carryOut(order);
		}),
	);
	ipcMain.handle("live-report", (event, report: LiveReport) =>
		plainResult(() => {
			const owner = [window, ...saving].find((each) => each?.webContents === event.sender);
			if (!isTrustedRenderer(event) || !owner)
				throw new Error("Only the Live window can ask this.");
			if (owner !== window && report.do !== "ended") return;
			return hear(owner, report);
		}),
	);

	ipcMain.on("live-picture", (event, picture: unknown) => {
		if (window && event.sender === window.webContents) camera.show(picture);
	});

	return {
		/** Opens the Live window for the check, without the recording bar. */
		openForCheck: () => share({ isCheck: true }),
		isLiveWindow: (contents: Electron.WebContents) => window?.webContents === contents,
		isOn: () => status.phase !== "off",
		isOnAir: () => status.phase === "onAir",
		stop: () => void stop(),
	};
}

export type Live = ReturnType<typeof createLive>;
