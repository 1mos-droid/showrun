import { setTimeout as sleep } from "node:timers/promises";
import type { AgentStepsTarget } from "../../../src/shared/agentSteps";
import type { RecordingChoice, ShootSources } from "../../../src/shared/shootAgain";
import type { AgentDesktop } from "../electronDesktop";
import type { Monitor } from "../hyprlandDesktop";
import type { TextBox } from "../screenText";
import { findWindow } from "./findWindow";
import type { Size } from "./lastTake";
import { monitorOf } from "./screenNow";

// What to record, so that a new take shows the same as the last one.

/** The screen of the last take, or the one that is most like it. */
function findScreen(
	monitors: readonly Monitor[],
	{ name, area, size }: { name: string; area?: TextBox; size?: Size },
): Monitor | undefined {
	const wanted = area ? undefined : size;
	return (
		monitors.find((monitor) => monitor.name === name) ??
		monitors.find(
			({ width, height }) => width === wanted?.width && height === wanted?.height,
		) ??
		monitors.find(({ focused }) => focused) ??
		monitors[0]
	);
}

/** The same part of a screen that may be smaller now. */
function fitOn(monitor: Monitor, area: TextBox): TextBox {
	const width = Math.min(area.width, monitor.width);
	const height = Math.min(area.height, monitor.height);
	return {
		x: Math.max(0, Math.min(area.x, monitor.width - width)),
		y: Math.max(0, Math.min(area.y, monitor.height - height)),
		width,
		height,
	};
}

const isSameSize = (a: Size, b: Size) =>
	Math.abs(a.width - b.width) <= 2 && Math.abs(a.height - b.height) <= 2;

/** As large as in a video of it. */
const inPixels = ({ width, height, imageScale }: Monitor): Size => ({
	width: width * imageScale,
	height: height * imageScale,
});

/**
 * What can be recorded now, and which of it the last take shows. A take that
 * was recorded by hand doesn't say, but a video as large as a screen shows it.
 */
export async function findSources(
	desktop: Pick<AgentDesktop, "monitors" | "windows" | "sourcePicker">,
	target?: AgentStepsTarget,
	video?: Size,
): Promise<ShootSources> {
	const [monitors, all] = await Promise.all([desktop.monitors(), desktop.windows()]);
	const windows = all.filter(({ own }) => !own);
	const isBySystem = desktop.sourcePicker === "system";
	let match: RecordingChoice | undefined;
	if (!target && !isBySystem) {
		const screen =
			video &&
			(monitors.find((monitor) => isSameSize(inPixels(monitor), video)) ??
				monitors.find((monitor) => isSameSize(monitor, video)));
		if (screen) match = { screen: screen.name };
	} else if (target?.kind === "screen" || isBySystem) {
		const screen = findScreen(monitors, target?.kind === "screen" ? target : { name: "" });
		const area = target?.kind === "screen" ? target.area : undefined;
		if (screen)
			match = {
				screen: screen.name,
				...(area && !isBySystem ? { area: fitOn(screen, area) } : {}),
			};
	} else if (target?.kind === "window") {
		const window = findWindow(windows, target);
		if (window) match = { window: window.address };
	}
	return {
		...(isBySystem ? { bySystem: true } : {}),
		screens: monitors.map(({ name, focused }) => ({ name, focused })),
		windows: windows.map(({ address, title, appClass }) => ({ address, title, app: appClass })),
		...(match ? { match } : {}),
	};
}

/** Where that is on the desktop right now, if it is known. */
export async function placeOfChoice(
	desktop: Pick<AgentDesktop, "monitor" | "windowBounds">,
	choice: RecordingChoice,
): Promise<TextBox | null> {
	if ("window" in choice) return (await desktop.windowBounds?.(choice.window)) ?? null;
	const { x, y, width, height } = await desktop.monitor(choice.screen);
	const { area } = choice;
	return area ? { ...area, x: x + area.x, y: y + area.y } : { x, y, width, height };
}

/** Gives a window the size that it had in the last take, if it lets itself be resized. */
export async function giveSize(
	desktop: Pick<AgentDesktop, "windowBounds" | "resizeWindow">,
	address: string,
	size: Size,
): Promise<void> {
	const now = await desktop.windowBounds?.(address);
	if (!now || !desktop.resizeWindow || isSameSize(now, size)) return;
	try {
		await desktop.resizeWindow(address, {
			width: Math.round(size.width),
			height: Math.round(size.height),
		});
		// The app draws itself in the new size.
		await sleep(500);
	} catch (error) {
		// The edits find their way in another size too.
		console.warn("The window keeps its size:", error);
	}
}

/**
 * How large the last take was in points, for one that didn't save it: as large
 * as the same thing is now if the shape fits, else what the screen makes of
 * its pixels.
 */
export function guessSize(video: Size, now: TextBox | null, monitors: Monitor[]): Size {
	const shape = ({ width, height }: Size) => width / height;
	if (now && Math.abs(shape(video) / shape(now) - 1) < 0.02)
		return { width: now.width, height: now.height };
	const { imageScale } = now ? monitorOf(monitors, now) : monitors[0];
	return { width: video.width / imageScale, height: video.height / imageScale };
}
