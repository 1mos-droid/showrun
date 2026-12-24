import path from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, ipcMain, type Rectangle, screen } from "electron";
import type { ShootQuestion } from "../src/shared/shootAgain";
import { getPackagedRendererBaseUrl } from "./rendererServer";

// The small window that asks the person when a step can't be done. It stays in
// a corner, so that the app under it can be put right, and is only there while
// a question is open: the recording waits meanwhile, so it is never in the video.

const WIDTH = 400;
const HEIGHT = 320;
const MARGIN = 24;

const here = path.dirname(fileURLToPath(import.meta.url));

const overlap = (a: Rectangle, b: Rectangle) =>
	a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export function createShootAgainWindow({
	onClosed,
	barBounds,
}: {
	onClosed(): void;
	/** The recording bar's window, where nothing under it can be clicked. */
	barBounds(): Rectangle | null;
}) {
	let window: BrowserWindow | null = null;
	let height = HEIGHT;

	/**
	 * In the lower right corner of the screen that is recorded, or in the left
	 * one when the button in question could be under it.
	 */
	function place(win: BrowserWindow, { step }: ShootQuestion, area: Rectangle | null) {
		const { workArea } = area
			? screen.getDisplayMatching({
					x: Math.round(area.x),
					y: Math.round(area.y),
					width: Math.round(area.width),
					height: Math.round(area.height),
				})
			: screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
		const right = workArea.x + workArea.width - WIDTH - MARGIN;
		const isCovered = area && step.at && area.x + step.at.cx * area.width > right - MARGIN;
		const corner = {
			x: isCovered ? workArea.x + MARGIN : right,
			y: workArea.y + workArea.height - height - MARGIN,
			width: WIDTH,
			height,
		};
		const bar = barBounds();
		const y = bar && overlap(corner, bar) ? bar.y - height : corner.y;
		win.setBounds({ ...corner, y: Math.max(workArea.y, y) });
	}

	function create() {
		const win = new BrowserWindow({
			width: WIDTH,
			height,
			frame: false,
			transparent: true,
			backgroundColor: "#00000000",
			resizable: false,
			minimizable: false,
			maximizable: false,
			fullscreenable: false,
			alwaysOnTop: true,
			skipTaskbar: true,
			hasShadow: false,
			show: false,
			title: "Shoot again",
			// The app keeps the keyboard, and with it any menu that is open.
			...(process.platform === "darwin" ? { type: "panel" as const } : {}),
			webPreferences: {
				preload: path.join(here, "preload.js"),
				nodeIntegration: false,
				contextIsolation: true,
			},
		});
		win.setAlwaysOnTop(true, "screen-saver");
		win.setVisibleOnAllWorkspaces(true, {
			visibleOnFullScreen: true,
			skipTransformProcessType: process.platform === "darwin",
		});
		// Where the system allows it, no picture of the screen shows it.
		win.setContentProtection(true);
		win.on("closed", () => {
			window = null;
			onClosed();
		});
		const query = { windowType: "shoot-again" };
		const base = process.env.VITE_DEV_SERVER_URL ?? getPackagedRendererBaseUrl();
		if (base) {
			const url = new URL(base);
			url.search = new URLSearchParams(query).toString();
			void win.loadURL(url.toString());
		} else {
			const app = process.env.APP_ROOT ?? path.join(here, "..");
			void win.loadFile(path.join(app, "dist", "index.html"), { query });
		}
		return win;
	}

	ipcMain.on("shoot-again-question-height", (event, wanted: unknown) => {
		if (!window || event.sender !== window.webContents || typeof wanted !== "number") return;
		const next = Math.round(Math.min(720, Math.max(120, wanted)));
		if (!Number.isFinite(next) || next === height) return;
		// It grows upwards, wherever it was moved to.
		const bounds = window.getBounds();
		window.setBounds({ ...bounds, y: bounds.y + bounds.height - next, height: next });
		height = next;
	});

	return {
		/** Has it ready, so that a question shows at once. */
		prepare() {
			window ??= create();
		},
		/** `area` is what is recorded, in points of the desktop. */
		show(question: ShootQuestion | undefined, area: Rectangle | null) {
			if (!question) return window?.isVisible() ? window.hide() : undefined;
			window ??= create();
			const win = window;
			if (win.isVisible()) return;
			place(win, question, area);
			const raise = () => {
				if (!win.isDestroyed() && win.isVisible()) win.moveTop();
			};
			const appear = () => {
				if (win.isDestroyed()) return;
				win.showInactive();
				// Some window managers put a window that doesn't take the focus under
				// others at first, whatever was asked before that.
				raise();
				setTimeout(raise, 150);
			};
			if (win.webContents.isLoading()) win.webContents.once("did-finish-load", appear);
			else appear();
		},
		close() {
			window?.destroy();
		},
	};
}
