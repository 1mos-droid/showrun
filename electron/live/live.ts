import { type BrowserWindow, ipcMain } from "electron";
import type { LiveCommand, LiveSetup, LiveShare } from "../../src/shared/live";
import { startInteractionCapture } from "../ipc/cursor/interaction";
import { isLinuxWaylandPointerCaptureAvailable } from "../ipc/cursor/linuxWaylandPointer";
import { adoptWindowShareFromFrame } from "../ipc/cursor/portalShareTracking";
import { isPointerKnown } from "../ipc/cursor/telemetry";
import { plainResult } from "../ipc/plainResult";
import { followPointerForLive } from "../ipc/recording/handlers/recordingState";
import {
	findPortalDisplayForFrame,
	isLikelyLinuxWaylandSession,
} from "../ipc/register/sourceMapping";
import { clearPortalPicker, consumePortalPicker } from "../ipc/state";
import { getScreen } from "../ipc/utils";
import { isTrustedRenderer } from "../trustedRenderer";
import { followLivePointer } from "./livePointerSource";
import { createLiveWindow } from "./liveWindow";

// Live mode, seen from the main process: the Live window, and what it can't know
// by itself, such as where the pointer is.

export function createLive() {
	let window: BrowserWindow | null = null;
	let isCheck = false;
	let stopPointer: (() => void) | undefined;

	function forgetPointer() {
		stopPointer?.();
		stopPointer = undefined;
		followPointerForLive(false);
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
		followPointerForLive(true);
		if (process.platform === "linux" && process.env.HYPRLAND_INSTANCE_SIGNATURE)
			adoptWindowShareFromFrame(frame, () => void startInteractionCapture());
		stopPointer = followLivePointer((points) => {
			if (!owner.isDestroyed() && isPointerKnown())
				owner.webContents.send("live-points", points);
		});
		return isPointerKnown();
	}

	function answer(command: LiveCommand) {
		if (!window) throw new Error("Live mode isn't on.");
		switch (command.do) {
			case "setup": {
				const drawsPointer =
					process.platform !== "linux" ||
					!isLikelyLinuxWaylandSession(process.env) ||
					isLinuxWaylandPointerCaptureAvailable();
				return { drawsPointer, isCheck } satisfies LiveSetup;
			}
			case "followPointer":
				return followPointer(window, command.share);
		}
	}

	ipcMain.handle("live", (event, command: LiveCommand) =>
		plainResult(() => {
			if (!isTrustedRenderer(event) || event.sender !== window?.webContents)
				throw new Error("Only the Live window can ask this.");
			return answer(command);
		}),
	);

	return {
		/** Opens the Live window for what is chosen as the source. */
		open(options: { isCheck?: boolean } = {}) {
			if (window) return window;
			isCheck = options.isCheck ?? false;
			const opened = createLiveWindow();
			window = opened;
			opened.on("closed", () => {
				window = null;
				forgetPointer();
				clearPortalPicker();
			});
			return opened;
		},
		isLiveWindow: (contents: Electron.WebContents) => window?.webContents === contents,
		close() {
			window?.destroy();
		},
	};
}

export type Live = ReturnType<typeof createLive>;
