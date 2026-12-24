import {
	type ClipRegion,
	type CursorTelemetryPoint,
	getClipSourceEndMs,
	getClipSourceStartMs,
	sortClipRegions,
} from "../types";
import { isRecordedCursorVisible } from "./cursorPosition";
import { getCursorPressIntervals } from "./cursorPress";

// The camera needs a moment to get somewhere. A quick hand has clicked a button
// before the camera is there, so the camera has to know where the next click is.

/** The camera sets off this long before a click. */
export const SET_OFF_MS = 700;

type Click = {
	/** When the finished video shows it. */
	atMs: number;
	/** The camera doesn't look at it before that. */
	fromMs: number;
	cx: number;
	cy: number;
};
type Clips = readonly ClipRegion[] | undefined;

const known = new WeakMap<
	CursorTelemetryPoint[],
	{ length: number; clips: Clips; clicks: Click[] }
>();

/** The clicks that the video shows, on its own clock. */
function shownClicks(samples: CursorTelemetryPoint[], clips: Clips): Click[] {
	const last = known.get(samples);
	if (last?.length === samples.length && last.clips === clips) return last.clicks;
	const presses = getCursorPressIntervals(samples, Number.POSITIVE_INFINITY).filter(({ down }) =>
		isRecordedCursorVisible(samples, down.timeMs),
	);
	const parts = clips
		? sortClipRegions([...clips]).map((clip) => ({
				startMs: clip.startMs,
				sourceStartMs: getClipSourceStartMs(clip),
				sourceEndMs: getClipSourceEndMs(clip),
				speed: clip.speed > 0 ? clip.speed : 1,
			}))
		: [{ startMs: 0, sourceStartMs: 0, sourceEndMs: Number.POSITIVE_INFINITY, speed: 1 }];
	let freeMs = Number.NEGATIVE_INFINITY;
	const clicks = parts.flatMap(({ startMs, sourceStartMs, sourceEndMs, speed }) =>
		presses
			.filter(({ down }) => down.timeMs >= sourceStartMs && down.timeMs < sourceEndMs)
			.map(({ down, endTimeMs }): Click => {
				const shownAt = (ms: number) => startMs + (ms - sourceStartMs) / speed;
				const atMs = shownAt(down.timeMs);
				const fromMs = Math.max(atMs - SET_OFF_MS, freeMs);
				// While something is dragged, the camera stays with it.
				freeMs = shownAt(Math.min(endTimeMs, sourceEndMs));
				return { atMs, fromMs, cx: down.cx, cy: down.cy };
			}),
	);
	known.set(samples, { length: samples.length, clips, clicks });
	return clicks;
}

/** Where the next click will be, when the camera has to set off for it. */
export function comingClick(
	samples: CursorTelemetryPoint[],
	clips: Clips,
	timeMs: number,
	untilMs: number,
): { cx: number; cy: number } | null {
	const clicks = shownClicks(samples, clips);
	let low = 0;
	let high = clicks.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (clicks[middle].atMs <= timeMs) low = middle + 1;
		else high = middle;
	}
	const next = clicks[low];
	return next && timeMs >= next.fromMs && next.atMs < untilMs ? next : null;
}
