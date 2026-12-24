import { describe, expect, it } from "vitest";
import {
	type ClipRegion,
	getClipSourceEndMs,
	getClipSourceStartMs,
	type ZoomRegion,
} from "../types";
import { partOfVideo, partsOfChapters } from "./videoPart";

type Whole = Parameters<typeof partOfVideo>[0];

const zoom = (id: string, startMs: number, endMs: number): ZoomRegion => ({
	id,
	startMs,
	endMs,
	depth: 3,
	focus: { cx: 0.5, cy: 0.5 },
});

/** The recording's seconds 1–4, then its seconds 6–10 at double speed. */
const clipRegions: ClipRegion[] = [
	{ id: "a", startMs: 0, endMs: 3000, sourceStartMs: 1000, sourceEndMs: 4000, speed: 1 },
	{ id: "b", startMs: 3000, endMs: 5000, sourceStartMs: 6000, sourceEndMs: 10_000, speed: 2 },
];
const zoomRegions = [zoom("early", 500, 1500), zoom("late", 3500, 4500)];
const whole = {
	timeline: {
		clipRegions,
		zoomRegions,
		annotationRegions: [],
		audioRegions: [],
		sourceAudioTrackSettingsByClip: {},
		speedRegions: [],
		trimRegions: [
			{ id: "1", startMs: 0, endMs: 1000 },
			{ id: "2", startMs: 4000, endMs: 6000 },
			{ id: "3", startMs: 10_000, endMs: 12_000 },
		],
		autoCaptions: [{ id: "c", startMs: 1200, endMs: 2000, text: "Hello" }],
	},
	effectiveZoomRegions: zoomRegions,
	effectiveSpeedRegions: [{ id: "clip-speed-b", startMs: 6000, endMs: 10_000, speed: 2 }],
} as unknown as Whole;

/** What of the recording is shown. */
const shown = ({ timeline }: Whole) =>
	timeline.clipRegions.map((clip) => [
		clip.startMs,
		clip.endMs,
		getClipSourceStartMs(clip),
		getClipSourceEndMs(clip),
	]);

describe("a part of the finished video", () => {
	it("shows only that part, and begins at zero", () => {
		const part = partOfVideo(whole, { startMs: 3500, endMs: 5000 });
		expect(shown(part)).toEqual([[0, 1500, 7000, 10_000]]);
		expect(part.effectiveZoomRegions).toMatchObject([{ startMs: 0, endMs: 1000 }]);
		expect(part.effectiveSpeedRegions).toMatchObject([
			{ startMs: 7000, endMs: 10_000, speed: 2 },
		]);
		expect(part.timeline.trimRegions).toMatchObject([
			{ startMs: 0, endMs: 7000 },
			{ startMs: 10_000, endMs: 12_000 },
		]);
	});

	it("keeps the cut that is in the middle of it", () => {
		const part = partOfVideo(whole, { startMs: 2000, endMs: 4000 });
		expect(shown(part)).toEqual([
			[0, 1000, 3000, 4000],
			[1000, 2000, 6000, 8000],
		]);
		expect(part.timeline.trimRegions).toMatchObject([
			{ startMs: 0, endMs: 3000 },
			{ startMs: 4000, endMs: 6000 },
			{ startMs: 8000, endMs: 12_000 },
		]);
	});

	it("is the same video when it is all of it", () => {
		const part = partOfVideo(whole, { startMs: 0, endMs: 5000 });
		expect(shown(part)).toEqual(shown(whole));
		expect(part.timeline.trimRegions).toMatchObject(
			whole.timeline.trimRegions.map(({ startMs, endMs }) => ({ startMs, endMs })),
		);
		expect(part.effectiveSpeedRegions).toEqual(whole.effectiveSpeedRegions);
	});

	it("doesn't change the project", () => {
		const before = structuredClone(whole);
		partOfVideo(whole, { startMs: 1000, endMs: 2000 });
		expect(whole).toEqual(before);
	});
});

it("names a chapter's file after the chapter", () => {
	const files = partsOfChapters([
		{ id: "1", title: "Create: a project?", startMs: 0, endMs: 1000 },
		{ id: "2", title: "Share it.", startMs: 1000, endMs: 3000 },
	]);
	expect(files.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
		[0, 1000],
		[1000, 3000],
	]);
	for (const { fileName } of files) expect(fileName).toMatch(/^\d [^\\/:*?"<>|]+\.gif$/);
});
