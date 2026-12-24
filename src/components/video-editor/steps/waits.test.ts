import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { AgentStep } from "../../../shared/agentSteps";
import { withSourceEnd } from "../clipSpanChange";
import { shownAt, sourceSpan } from "../reshoot/mapClips";
import { eventOf, isAct } from "../reshoot/matchSteps";
import { coveredBy, lengthOf, type Span, shared, without } from "../reshoot/spans";
import {
	type AnnotationRegion,
	type AudioRegion,
	type CaptionCue,
	type ClipRegion,
	DEFAULT_ANNOTATION_STYLE,
	type ZoomRegion,
} from "../types";
import { type Cut, cutOut, findWaits, putBackCut, readingMs, type TimelineEdit } from "./waits";

const click = (id: string, pressMs: number, note?: string): AgentStep => ({
	id,
	action: "click",
	startMs: pressMs - 200,
	endMs: pressMs + 100,
	pressMs,
	...(note ? { note } : {}),
});

const whole = (durationMs: number): ClipRegion[] => [
	{ id: "clip-1", startMs: 0, endMs: durationMs, speed: 1 },
];

const edit = (changes: Partial<TimelineEdit>): TimelineEdit => ({
	clipRegions: [],
	zoomRegions: [],
	annotationRegions: [],
	audioRegions: [],
	sourceAudioTrackSettingsByClip: {},
	...changes,
});

const text = (id: string, content: string, span: Span): AnnotationRegion => ({
	...span,
	id,
	type: "text",
	content,
	position: { x: 10, y: 10 },
	size: { width: 30, height: 10 },
	style: { ...DEFAULT_ANNOTATION_STYLE },
	zIndex: 1,
});

const zoom = (id: string, startMs: number, endMs: number): ZoomRegion => ({
	id,
	startMs,
	endMs,
	depth: 3,
	focus: { cx: 0.5, cy: 0.5 },
});

/** An agent clicks, thinks for six seconds, and clicks again. */
const steps = [click("a", 2000), click("b", 10_000)];
const still = [
	{ startMs: 0, endMs: 1800 },
	{ startMs: 2500, endMs: 9700 },
	{ startMs: 10_500, endMs: 15_000 },
];

describe("finding the waiting time", () => {
	it("leaves enough to see what a step did", () => {
		expect(findWaits({ steps, still }, edit({ clipRegions: whole(15_000) }))).toEqual([
			{ startMs: 900, endMs: 1500 },
			{ startMs: 3400, endMs: 9400 },
			// The video ends on the result.
			{ startMs: 12_000, endMs: 15_000 },
		]);
	});

	it("keeps a click that nothing on the screen shows", () => {
		const waits = findWaits(
			{ steps: [...steps, click("c", 6000)], still },
			edit({ clipRegions: whole(15_000) }),
		);
		expect(waits.slice(1, 3)).toEqual([
			{ startMs: 3400, endMs: 5700 },
			{ startMs: 6901, endMs: 9400 },
		]);
	});

	it("leaves time to read a note, a caption, or a text on the picture", () => {
		const said = "This opens the dialog where you name the new project and choose a folder.";
		const need = readingMs(said);
		const left = (waits: Span[], span: Span) => lengthOf(span) - coveredBy(span, waits);
		const clipRegions = whole(15_000);

		const noted = [click("a", 2000, said), click("b", 10_000, "Create it.")];
		const byNote = findWaits({ steps: noted, still }, edit({ clipRegions }));
		expect(left(byNote, { startMs: 1800, endMs: 9800 })).toBe(need);

		const cue = { id: "1", startMs: 2600, endMs: 9000, text: said };
		const byCaption = findWaits({ steps, still }, edit({ clipRegions }), [cue]);
		expect(left(byCaption, cue)).toBe(need);

		const region = text("t", said, { startMs: 3000, endMs: 9000 });
		const byText = findWaits(
			{ steps, still },
			edit({ clipRegions, annotationRegions: [region] }),
		);
		expect(left(byText, region)).toBe(need);
	});

	it("doesn't cut into a voice, but under music it does", () => {
		const clipRegions = whole(15_000);
		const sound = (startMs: number, endMs: number): AudioRegion => ({
			id: `${startMs}`,
			startMs,
			endMs,
			audioPath: "/sound.wav",
			volume: 1,
		});
		const all = findWaits({ steps, still }, edit({ clipRegions }));
		const music = findWaits(
			{ steps, still },
			edit({ clipRegions, audioRegions: [sound(0, 15_000)] }),
		);
		expect(music).toEqual(all);
		const voice = sound(4000, 8000);
		const spoken = findWaits({ steps, still }, edit({ clipRegions, audioRegions: [voice] }));
		expect(coveredBy(voice, spoken)).toBe(0);
	});

	it("finds it in the finished video, whatever was cut and sped up already", () => {
		const clipRegions: ClipRegion[] = [
			{ id: "1", startMs: 0, endMs: 1500, speed: 2, sourceStartMs: 0 },
			withSourceEnd(
				{ id: "2", startMs: 1500, endMs: 6500, speed: 1, sourceStartMs: 7000 },
				12_000,
			),
		];
		expect(findWaits({ steps, still }, edit({ clipRegions }))).toEqual([
			// 7000 to 9700 is still there, so it is shown from 1500 to 4200.
			{ startMs: 2400, endMs: 3900 },
		]);
	});

	it("finds nothing when nothing waits", () => {
		const quick = [{ startMs: 2100, endMs: 3200 }];
		expect(findWaits({ steps, still: quick }, edit({ clipRegions: whole(15_000) }))).toEqual(
			[],
		);
		expect(findWaits({ steps, still }, edit({}))).toEqual([]);
	});
});

describe("cutting it out", () => {
	const before = edit({
		clipRegions: whole(15_000),
		zoomRegions: [zoom("z1", 1500, 5000), zoom("z2", 9000, 11_000), zoom("z3", 13_000, 14_000)],
		annotationRegions: [text("t", "Here", { startMs: 9500, endMs: 11_500 })],
		audioRegions: [
			{ id: "m", startMs: 0, endMs: 15_000, audioPath: "/music.mp3", volume: 0.4 },
			{ id: "v", startMs: 9800, endMs: 11_800, audioPath: "/voice.wav", volume: 1 },
		],
		sourceAudioTrackSettingsByClip: { "clip-1": { mic: { volume: 0.5, normalize: true } } },
	});
	const waits = [
		{ startMs: 3400, endMs: 9400 },
		{ startMs: 12_000, endMs: 15_000 },
	];
	const cut = cutOut(before, waits);

	it("moves everything along", () => {
		expect(cut.cutMs).toBe(9000);
		const { clipRegions, zoomRegions, annotationRegions, audioRegions } = cut.after;
		expect(clipRegions.map((clip) => [clip.startMs, clip.endMs, sourceSpan(clip)])).toEqual([
			[0, 3400, { startMs: 0, endMs: 3400 }],
			[3400, 6000, { startMs: 9400, endMs: 12_000 }],
		]);
		expect(zoomRegions).toEqual([
			expect.objectContaining({ id: "z1", startMs: 1500, endMs: 3400 }),
			expect.objectContaining({ id: "z2", startMs: 3400, endMs: 5000 }),
		]);
		expect(annotationRegions).toEqual([
			expect.objectContaining({ id: "t", startMs: 3500, endMs: 5500 }),
		]);
		expect(audioRegions).toEqual([
			// Music ends with the video. A voice keeps its length.
			expect.objectContaining({ id: "m", startMs: 0, endMs: 6000 }),
			expect.objectContaining({ id: "v", startMs: 3800, endMs: 5800 }),
		]);
		expect(Object.values(cut.after.sourceAudioTrackSettingsByClip)).toEqual([
			{ mic: { volume: 0.5, normalize: true } },
			{ mic: { volume: 0.5, normalize: true } },
		]);
	});

	it("can be taken back, also after other changes", () => {
		expect(putBackCut(cut.after, cut)).toEqual(before);
		const [first, second] = cut.after.zoomRegions;
		const changed = {
			...cut.after,
			zoomRegions: [{ ...second, startMs: 3600, endMs: 4600 }],
			annotationRegions: [
				...cut.after.annotationRegions,
				text("new", "New", { startMs: 3500, endMs: 4500 }),
			],
		};
		expect(first.id).toBe("z1");
		const back = putBackCut(changed, cut);
		expect(back?.clipRegions).toBe(before.clipRegions);
		// z1 was deleted since, z2 was changed, and z3 was only shown while waiting.
		expect(back?.zoomRegions).toEqual([
			expect.objectContaining({ id: "z2", startMs: 9600, endMs: 10_600 }),
			expect.objectContaining({ id: "z3", startMs: 13_000, endMs: 14_000 }),
		]);
		expect(back?.annotationRegions).toEqual([
			before.annotationRegions[0],
			expect.objectContaining({ id: "new", startMs: 9500, endMs: 10_500 }),
		]);
	});

	it("can't be taken back once the clips were changed", () => {
		const [first, ...others] = cut.after.clipRegions;
		const clipRegions = [{ ...first, muted: true }, ...others];
		expect(putBackCut({ ...cut.after, clipRegions }, cut)).toBeNull();
	});

	it("never takes out everything", () => {
		const all = cutOut(before, [{ startMs: 0, endMs: 15_000 }]);
		expect(all).toMatchObject({ cutMs: 0, after: before });
	});
});

// Random takes with random edits.

type Shot = { pause: number; length: number; busy: boolean };
const shots = fc.array(
	fc.record({
		pause: fc.integer({ min: 0, max: 9000 }),
		length: fc.integer({ min: 0, max: 2500 }),
		busy: fc.boolean(),
	}),
	{ minLength: 1, maxLength: 8 },
);

function shoot(plan: Shot[], tailMs: number) {
	let time = 0;
	const steps: AgentStep[] = [];
	const still: Span[] = [];
	for (const [index, { pause, length, busy }] of plan.entries()) {
		if (!busy && pause > 250) still.push({ startMs: time, endMs: time + pause });
		time += pause;
		const action = index % 3 === 2 ? "type" : "click";
		steps.push({
			id: `s${index}`,
			action,
			startMs: time,
			endMs: time + length,
			...(action === "click" ? { pressMs: time + Math.round(length / 2) } : {}),
			...(index % 2 ? { note: "Something to read here, for a while." } : {}),
		});
		time += length;
	}
	still.push({ startMs: time, endMs: time + tailMs });
	return { steps, still, durationMs: time + tailMs };
}

/** What is left of the recording after some cuts, at some speeds. */
function clipsOf(edges: number[], speeds: number[], durationMs: number): ClipRegion[] {
	const marks = [0, ...edges.map((edge) => Math.round(edge * durationMs)), durationMs];
	const sorted = [...new Set(marks)].sort((a, b) => a - b);
	let timelineMs = 0;
	return sorted.slice(1).flatMap((sourceEndMs, index) => {
		const speed = speeds[index % speeds.length];
		// Every third part was cut out.
		if (index % 3 === 1) return [];
		const length = Math.max(1, Math.round((sourceEndMs - sorted[index]) / speed));
		const startMs = timelineMs;
		timelineMs += length;
		return [
			withSourceEnd(
				{
					id: `c${index}`,
					startMs,
					endMs: timelineMs,
					speed,
					sourceStartMs: sorted[index],
				},
				sourceEndMs,
			),
		];
	});
}

const cases = fc.record({
	plan: shots,
	tailMs: fc.integer({ min: 300, max: 8000 }),
	edges: fc.array(fc.double({ min: 0.02, max: 0.98, noNaN: true }), { maxLength: 5 }),
	speeds: fc.array(fc.constantFrom(1, 1, 1.5, 2, 0.5), { minLength: 1, maxLength: 5 }),
	places: fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 4, maxLength: 4 }),
});

function prepare({
	plan,
	tailMs,
	edges,
	speeds,
	places,
}: typeof cases extends fc.Arbitrary<infer T> ? T : never) {
	const take = shoot(plan, tailMs);
	const clipRegions = clipsOf(edges, speeds, take.durationMs);
	const endMs = clipRegions[clipRegions.length - 1].endMs;
	const [a, b, c, d] = places.map((place) => Math.round(place * endMs));
	const span = (x: number, y: number) => ({
		startMs: Math.min(x, y),
		endMs: Math.max(Math.min(x, y) + 1, x, y),
	});
	const before = edit({
		clipRegions,
		zoomRegions: a !== b ? [zoom("z", Math.min(a, b), Math.max(a, b))] : [],
		annotationRegions: c !== d ? [text("t", "Some words to read.", span(c, d))] : [],
		audioRegions: [
			{ id: "v", ...span(a, d), audioPath: "/v.wav", volume: 1 },
			{ id: "m", startMs: 0, endMs, audioPath: "/m.mp3", volume: 1 },
		],
	});
	const captions: CaptionCue[] =
		b % 2 ? [{ id: "1", ...span(b, c), text: "A caption that has to be read." }] : [];
	const waits = findWaits(take, before, captions);
	return { take, before, captions, waits, cut: cutOut(before, waits) };
}

const shownOf = (span: Span, clips: readonly ClipRegion[]) =>
	clips.reduce((total, clip) => {
		const part = shared(span, sourceSpan(clip));
		return total + (part ? lengthOf(part) / clip.speed : 0);
	}, 0);

describe("with random takes and edits", () => {
	it("takes out only waiting time", () => {
		fc.assert(
			fc.property(cases, (random) => {
				const { take, before, captions, waits, cut } = prepare(random);
				const { clipRegions, audioRegions, annotationRegions } = cut.after;
				// In order, and in one piece from the start to the end.
				for (const [index, wait] of waits.entries()) {
					expect(lengthOf(wait)).toBeGreaterThanOrEqual(400);
					if (index) expect(wait.startMs).toBeGreaterThanOrEqual(waits[index - 1].endMs);
				}
				let end = 0;
				for (const clip of clipRegions) {
					expect(clip.startMs).toBe(end);
					expect(clip.endMs).toBeGreaterThan(clip.startMs);
					end = clip.endMs;
				}
				const oldEnd = before.clipRegions[before.clipRegions.length - 1].endMs;
				expect(end).toBe(oldEnd - cut.cutMs);

				// Whatever was cut out was still, and nobody did anything.
				const gone = before.clipRegions.flatMap((clip) =>
					without(
						sourceSpan(clip),
						clipRegions.map((other) => sourceSpan(other)),
					),
				);
				for (const part of gone) {
					expect(coveredBy(part, take.still)).toBeCloseTo(lengthOf(part), 3);
					for (const step of take.steps.filter(isAct)) {
						const event = eventOf(step);
						if (event)
							expect(part.startMs < event.endMs && part.endMs > event.startMs).toBe(
								false,
							);
					}
				}

				// Voices keep their length, and texts can still be read.
				const voice = audioRegions.find(({ id }) => id === "v");
				const oldVoice = before.audioRegions[0];
				const underAll = oldVoice.startMs <= 1000 && oldVoice.endMs >= oldEnd - 1000;
				if (voice && !underAll) expect(lengthOf(voice)).toBe(lengthOf(oldVoice));
				const [note] = before.annotationRegions;
				if (note) {
					const left = annotationRegions.reduce(
						(total, region) => total + lengthOf(region),
						0,
					);
					const need = Math.min(lengthOf(note), readingMs(note.content));
					expect(left).toBeGreaterThanOrEqual(need - 3);
				}
				for (const cue of captions) {
					const was = shownOf(cue, before.clipRegions);
					const need = Math.min(was, readingMs(cue.text));
					expect(shownOf(cue, clipRegions)).toBeGreaterThanOrEqual(
						need - 3 * clipRegions.length,
					);
				}
			}),
			{ numRuns: 400 },
		);
	});

	it("finds nothing more the second time, and can be taken back", () => {
		fc.assert(
			fc.property(cases, (random) => {
				const { take, before, captions, cut } = prepare(random);
				const more = findWaits(take, cut.after, captions);
				// Rounding at other speeds can leave a little.
				expect(more.reduce((total, wait) => total + lengthOf(wait), 0)).toBeLessThan(1);
				const back = putBackCut(cut.after, cut) as Cut["before"];
				expect(back).toEqual(before);
				expect(shownAt(back.clipRegions[0], sourceSpan(back.clipRegions[0]).startMs)).toBe(
					0,
				);
			}),
			{ numRuns: 400 },
		);
	});
});
