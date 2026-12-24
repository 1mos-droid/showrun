import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { AgentStep } from "../../../shared/agentSteps";
import { withSourceEnd } from "../clipSpanChange";
import type { ClipRegion } from "../types";
import { chaptersOf, listChapters } from "./chapters";
import { formatClock, sayDuration } from "./clock";
import { captionsFromNotes, followNotes, showNotes } from "./noteCaptions";
import { isUntouched } from "./useWaitingTime";
import { cutOut, findWaits, readingMs } from "./waits";

const step = (id: string, startMs: number, note?: string, endMs = startMs + 300): AgentStep => ({
	id,
	action: "click",
	startMs,
	endMs,
	...(note ? { note } : {}),
});
const chapter = (id: string, startMs: number, note: string): AgentStep => ({
	id,
	action: "chapter",
	startMs,
	endMs: startMs,
	note,
});
const whole = (durationMs: number): ClipRegion[] => [
	{ id: "clip-1", startMs: 0, endMs: durationMs, speed: 1 },
];
/** Shows parts of the recording, one after the other. */
const clipsOf = (...parts: [startMs: number, endMs: number, speed?: number][]): ClipRegion[] => {
	let at = 0;
	return parts.map(([sourceStartMs, sourceEndMs, speed = 1], index) => {
		const startMs = at;
		at += Math.round((sourceEndMs - sourceStartMs) / speed);
		return withSourceEnd(
			{ id: `${index}`, startMs, endMs: at, speed, sourceStartMs },
			sourceEndMs,
		);
	});
};

describe("captions from notes", () => {
	const long = "This opens the dialog where you name the new project and choose a folder for it.";

	it("begin with their step and stay until they can be read", () => {
		const steps = [
			chapter("c", 0, "Create a project"),
			step("a", 1000, "Open it."),
			step("b", 6000),
			step("d", 9000, long),
		];
		expect(captionsFromNotes(steps, whole(30_000))).toEqual([
			{ id: "note-a", startMs: 1000, endMs: 2200, text: "Open it." },
			{ id: "note-d", startMs: 9000, endMs: 9000 + readingMs(long), text: long },
		]);
	});

	it("stay while their step lasts, but not into the next one", () => {
		const typing = { ...step("a", 1000, "Name it.", 5000), action: "type" as const };
		const [first] = captionsFromNotes([typing], whole(9000));
		expect(first.endMs).toBe(5800);
		const [early] = captionsFromNotes([typing, step("b", 5200, "Next.")], whole(9000));
		expect(early.endMs).toBe(5200);
	});

	it("leave out what was cut, and wait for what comes after a cut", () => {
		const steps = [
			step("a", 1000, long),
			step("b", 20_000, "Gone."),
			step("c", 30_000, "Last."),
		];
		const clips = clipsOf([0, 2000], [12_000, 16_000, 2], [29_000, 34_000]);
		const captions = captionsFromNotes(steps, clips);
		expect(captions.map(({ id }) => id)).toEqual(["note-a", "note-c"]);
		// One second before the cut, two seconds after it, and the rest isn't there.
		expect(captions[0].endMs).toBe(16_000);
	});

	it("follow their notes, unless someone wrote something else", () => {
		const before = [step("a", 1000, "One"), step("b", 5000, "Two"), step("c", 9000)];
		const captions = captionsFromNotes(before, whole(12_000));
		expect(showNotes(captions)).toBe(true);
		captions[1] = { ...captions[1], text: "My own words" };
		const now = [step("a", 1000, "Uno"), step("b", 5000, "Dos"), step("c", 9000, "Tres")];
		expect(followNotes(captions, before, now, whole(12_000))?.map(({ text }) => text)).toEqual([
			"Uno",
			"My own words",
			"Tres",
		]);
		const less = [step("a", 1000), step("b", 5000, "Two"), step("c", 9000)];
		expect(followNotes(captions, before, less, whole(12_000))?.map(({ text }) => text)).toEqual(
			["My own words"],
		);
		expect(followNotes(captions, before, before, whole(12_000))).toBeNull();
		const spoken = [{ id: "caption-1", startMs: 0, endMs: 900, text: "Hello" }];
		expect(followNotes(spoken, before, now, whole(12_000))).toBeNull();
	});

	it("can be read after the waiting time was cut, whatever comes first", () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.record({ pause: fc.integer({ min: 400, max: 9000 }), note: fc.boolean() }),
					{ minLength: 1, maxLength: 7 },
				),
				(plan) => {
					let time = 0;
					const steps: AgentStep[] = [];
					const still = [];
					for (const [index, { pause, note }] of plan.entries()) {
						still.push({ startMs: time, endMs: time + pause });
						time += pause;
						steps.push(
							step(`${index}`, time, note ? "A few words to read." : undefined),
						);
						time += 300;
					}
					still.push({ startMs: time, endMs: time + 6000 });
					const edit = {
						clipRegions: whole(time + 6000),
						zoomRegions: [],
						annotationRegions: [],
						audioRegions: [],
						sourceAudioTrackSettingsByClip: {},
					};
					const first = cutOut(edit, findWaits({ steps, still }, edit)).after;
					const captions = captionsFromNotes(steps, edit.clipRegions);
					const second = cutOut(edit, findWaits({ steps, still }, edit, captions)).after;
					const shownMs = (clips: ClipRegion[], from: number, to: number) =>
						clips.reduce((sum, clip) => {
							const start = clip.sourceStartMs ?? 0;
							const end = start + clip.endMs - clip.startMs;
							return sum + Math.max(0, Math.min(to, end) - Math.max(from, start));
						}, 0);
					for (const [cues, clips] of [
						[captionsFromNotes(steps, first.clipRegions), first.clipRegions],
						[captions, second.clipRegions],
					] as const)
						for (const cue of cues) {
							const possible = Math.min(
								readingMs(cue.text),
								shownMs(edit.clipRegions, cue.startMs, cue.endMs),
							);
							expect(shownMs(clips, cue.startMs, cue.endMs)).toBeGreaterThanOrEqual(
								possible - 5,
							);
						}
				},
			),
			{ numRuns: 200 },
		);
	});
});

describe("chapters", () => {
	const steps = [
		chapter("1", 700, "Create a project"),
		step("a", 1000),
		chapter("2", 20_000, "Look around"),
		chapter("3", 65_000, "Find it again"),
	];

	it("are at their place in the finished video", () => {
		const clips = clipsOf([500, 10_000], [30_000, 40_000, 2], [70_000, 80_000]);
		const chapters = chaptersOf(steps, clips);
		expect(chapters).toEqual([
			{ id: "1", title: "Create a project", startMs: 0, endMs: 9500 },
			{ id: "2", title: "Look around", startMs: 9500, endMs: 14_500 },
			{ id: "3", title: "Find it again", startMs: 14_500, endMs: 24_500 },
		]);
		expect(listChapters(chapters)).toBe(
			"0:00 Create a project\n0:09 Look around\n0:14 Find it again",
		);
	});

	it("leave out what was cut", () => {
		const chapters = chaptersOf(steps, clipsOf([21_000, 30_000], [66_000, 70_000]));
		expect(chapters.map(({ title, startMs }) => [title, startMs])).toEqual([
			["Look around", 0],
			["Find it again", 9000],
		]);
		expect(chaptersOf(steps, [])).toEqual([]);
	});
});

describe("a new recording", () => {
	const timeline = (more: object = {}) => ({
		clipRegions: whole(5000),
		annotationRegions: [],
		audioRegions: [],
		autoCaptions: [],
		...more,
	});

	it("is untouched until someone cuts, speeds up, mutes or adds something", () => {
		expect(isUntouched(timeline(), 5000.4)).toBe(true);
		const [clip] = whole(5000);
		for (const clipRegions of [
			[],
			whole(4000),
			clipsOf([0, 2000], [2000, 5000]),
			clipsOf([1000, 5000]),
			[{ ...clip, speed: 2 }],
			[{ ...clip, muted: true }],
		])
			expect(isUntouched(timeline({ clipRegions }), 5000)).toBe(false);
		const autoCaptions = [{ id: "a", startMs: 0, endMs: 900, text: "Hello" }];
		expect(isUntouched(timeline({ autoCaptions }), 5000)).toBe(false);
	});
});

describe("times in words", () => {
	it("are short", () => {
		expect([0, 65_999, 3_725_000].map(formatClock)).toEqual(["0:00", "1:05", "1:02:05"]);
		expect([3400, 12_400, 59_960, 83_000].map((ms) => sayDuration(ms, "en"))).toEqual([
			"3.4 sec",
			"12 sec",
			"1:00",
			"1:23",
		]);
		expect(sayDuration(3400, "de")).toBe("3,4 Sek.");
	});
});
