import type { DesktopWindow } from "../hyprlandDesktop";
import { normalizeText } from "../screenText";

/** How many of their words two titles share, 0 to 1. */
function alike(a: string, b: string): number {
	const [first, second] = [a, b].map((title) => new Set(normalizeText(title).split(" ")));
	const shared = [...first].filter((word) => word && second.has(word));
	return shared.length / Math.max(1, Math.min(first.size, second.size));
}

/**
 * Finds a window of the last take again. Its address is a new one every time,
 * and its title may name another document now.
 */
export function findWindow(
	windows: readonly DesktopWindow[],
	{ title, app }: { title: string; app?: string },
): DesktopWindow | null {
	const isApp = ({ appClass }: DesktopWindow) =>
		app !== undefined && normalizeText(appClass) === normalizeText(app);
	const ofApp = windows.filter(isApp);
	const list = ofApp.length ? ofApp : windows;
	const [best] = list
		.map((window) => ({
			window,
			score: window.title === title ? 2 : alike(window.title, title),
		}))
		.sort((a, b) => b.score - a.score);
	if (best && best.score >= 0.5) return best.window;
	return ofApp.length === 1 ? ofApp[0] : null;
}
