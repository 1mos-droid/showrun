import path from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserWindow } from "electron";
import { getPackagedRendererBaseUrl } from "./rendererServer";

const here = path.dirname(fileURLToPath(import.meta.url));

/** What a window with a page of Showrun needs. */
export const PAGE_PREFERENCES = {
	preload: path.join(here, "preload.js"),
	nodeIntegration: false,
	contextIsolation: true,
};

/** Opens the page of this kind in a window. */
export function openPage(window: BrowserWindow, windowType: string) {
	const query = { windowType };
	const base = process.env.VITE_DEV_SERVER_URL ?? getPackagedRendererBaseUrl();
	if (!base) {
		const app = process.env.APP_ROOT ?? path.join(here, "..");
		return window.loadFile(path.join(app, "dist", "index.html"), { query });
	}
	const url = new URL(base);
	url.search = new URLSearchParams(query).toString();
	return window.loadURL(url.toString());
}
