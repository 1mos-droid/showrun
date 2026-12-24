import type { Span } from "../reshoot/spans";
import type { Chapter } from "../steps/chapters";
import { cutOut } from "../steps/waits";
import { clipsToSpeeds, clipsToTrims, getClipSourceEndMs } from "../types";
import { safeFileName } from "./exportFileName";
import type { ExportRunnerInput } from "./exportRunnerSupport";

/** A stretch of the finished video that becomes a file of its own. */
export type VideoPart = Span & { fileName: string };

/** One file for every chapter: "1 Create a project.gif". */
export const partsOfChapters = (chapters: readonly Chapter[]): VideoPart[] =>
	chapters.map(({ title, startMs, endMs }, index) => ({
		startMs,
		endMs,
		fileName: `${index + 1} ${safeFileName(title.slice(0, 80))}.gif`,
	}));

type Whole = Pick<ExportRunnerInput, "timeline" | "effectiveSpeedRegions" | "effectiveZoomRegions">;

/** The same project as if only one part of the finished video was left. */
export function partOfVideo<T extends Whole>(whole: T, { startMs, endMs }: Span): T {
	const { timeline } = whole;
	const videoEndMs = Math.max(0, ...timeline.clipRegions.map((clip) => clip.endMs));
	const { after } = cutOut(
		timeline,
		[
			{ startMs: 0, endMs: Math.round(startMs) },
			{ startMs: Math.round(endMs), endMs: videoEndMs },
		].filter((span) => span.endMs > span.startMs),
	);
	const { clipRegions, zoomRegions } = after;
	const recordingEndMs = Math.max(
		0,
		...timeline.clipRegions.map(getClipSourceEndMs),
		...timeline.trimRegions.map((trim) => trim.endMs),
	);
	return {
		...whole,
		timeline: {
			...timeline,
			...after,
			trimRegions: clipsToTrims(clipRegions, recordingEndMs),
		},
		effectiveZoomRegions: zoomRegions,
		effectiveSpeedRegions: clipsToSpeeds(clipRegions, timeline.speedRegions),
	};
}
