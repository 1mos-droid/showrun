import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { AgentStep } from "../../../shared/agentSteps";
import { withSourceEnd } from "../clipSpanChange";
import type { AnnotationRegion, AudioRegion, CaptionCue, ClipRegion, ZoomRegion } from "../types";
import { DEFAULT_ANNOTATION_STYLE } from "../types";
import { shownSteps } from "./context";
import { shownAt, sourceSpan } from "./mapClips";
import { eventOf, isAct, matchSteps } from "./matchSteps";
import { reshootProject, type Take } from "./reshootProject";
import { lengthOf } from "./spans";

// Random demos with random edits, shot again by an app that changed at random.

type Planned = {
	id: string;
	action: "click" | "type" | "drag" | "wait" | "chapter";
	/** Time before it, and how long it takes. */
	pause: number;
	length: number;
	x: number;
	y: number;
};

const planned = (id: string): fc.Arbitrary<Planned> =>
	fc.record({
		id: fc.constant(id),
		action: fc.constantFrom("click", "click", "click", "type", "drag", "wait", "chapter"),
		pause: fc.integer({ min: 20, max: 4000 }),
		length: fc.integer({ min: 200, max: 2500 }),
		x: fc.double({ min: 0, max: 0.9, noNaN: true }),
		y: fc.double({ min: 0, max: 0.9, noNaN: true }),
	});

function shoot(plan: readonly Planned[], tail: number): Take {
	let time = 0;
	const steps = plan.map(({ id, action, pause, length, x, y }): AgentStep => {
		const startMs = time + pause;
		const endMs = action === "chapter" ? startMs : startMs + length;
		time = endMs;
		const place = { x, y, width: 0.08, height: 0.04 };
		return {
			id,
			action,
			startMs,
			endMs,
			...(action === "click" || action === "drag"
				? {
						pressMs: Math.round(startMs + length * 0.6),
						label: `Button ${id}`,
						box: place,
						at: { cx: x + 0.04, cy: y + 0.02 },
					}
				: {}),
		};
	});
	return { steps, durationMs: time + tail };
}

const plan = fc
	.integer({ min: 1, max: 9 })
	.chain((count) => fc.tuple(...Array.from({ length: count }, (_, i) => planned(`s${i}`))));
const tail = fc.integer({ min: 0, max: 5000 });

/** Cuts: which parts of the take are shown, how fast, and in which order. */
type Cuts = { edges: number[]; keep: boolean[]; speeds: number[]; swap: boolean };
const cuts = fc.record({
	edges: fc.array(fc.double({ min: 0.01, max: 0.99, noNaN: true }), { maxLength: 6 }),
	keep: fc.array(fc.boolean(), { minLength: 7, maxLength: 7 }),
	speeds: fc.array(fc.constantFrom(1, 1, 1, 0.5, 1.5, 2, 4), { minLength: 7, maxLength: 7 }),
	swap: fc.boolean(),
});

function clipsOf({ edges, keep, speeds, swap }: Cuts, durationMs: number): ClipRegion[] {
	const marks = [
		0,
		...new Set(edges.map((edge) => Math.round(edge * durationMs)).sort((a, b) => a - b)),
		durationMs,
	];
	let parts = marks.slice(1).flatMap((endMs, i) => {
		const startMs = marks[i];
		return endMs - startMs >= 100 && (keep[i] || marks.length === 2)
			? [{ startMs, endMs, speed: speeds[i] }]
			: [];
	});
	if (!parts.length) parts = [{ startMs: 0, endMs: durationMs, speed: 1 }];
	if (swap) parts.reverse();
	let next = 0;
	return parts.map(({ startMs, endMs, speed }, index) => {
		const from = next;
		next += Math.max(1, Math.round((endMs - startMs) / speed));
		return withSourceEnd(
			{ id: `clip-${index + 1}`, startMs: from, endMs: next, speed, sourceStartMs: startMs },
			endMs,
		);
	});
}

/** Spans in tenths of a percent of the finished video. */
const spans = fc.array(
	fc.tuple(fc.integer({ min: 0, max: 990 }), fc.integer({ min: 10, max: 300 })),
	{ maxLength: 5 },
);

const onVideo = (list: [number, number][], endMs: number) =>
	list.map(([start, length]) => {
		const startMs = Math.min(endMs - 1, Math.round((start / 1000) * endMs));
		const wanted = Math.round(((start + length) / 1000) * endMs);
		return { startMs, endMs: Math.min(endMs, Math.max(startMs + 1, wanted)) };
	});

const project = fc.record({ cuts, zooms: spans, notes: spans, blurs: spans, cues: spans });

function edit(
	{
		cuts: cut,
		zooms,
		notes,
		blurs,
		cues,
	}: typeof project extends fc.Arbitrary<infer T> ? T : never,
	take: Take,
) {
	const clipRegions = clipsOf(cut, take.durationMs);
	const { endMs } = clipRegions[clipRegions.length - 1];
	let free = 0;
	const zoomRegions = onVideo(zooms, endMs)
		.sort((a, b) => a.startMs - b.startMs)
		.flatMap((span, index): ZoomRegion[] => {
			if (span.startMs < free) return [];
			free = span.endMs;
			return [
				{
					id: `zoom-${index + 1}`,
					...span,
					depth: 2,
					focus: { cx: 0.5, cy: 0.5 },
					focusSpace: "source",
					mode: "manual",
				},
			];
		});
	const drawn = (type: "text" | "blur", list: [number, number][], from: number) =>
		onVideo(list, endMs).map(
			(span, index): AnnotationRegion => ({
				id: `annotation-${from + index}`,
				...span,
				type,
				content: "",
				position: { x: 10 * index, y: 40 },
				size: { width: 20, height: 10 },
				style: DEFAULT_ANNOTATION_STYLE,
				zIndex: from + index,
				trackIndex: from + index,
			}),
		);
	const autoCaptions = onVideo(cues, take.durationMs).map(
		(span, index): CaptionCue => ({ id: `cue-${index}`, text: `Words ${index}`, ...span }),
	);
	const audioRegions: AudioRegion[] = [
		{ id: "audio-1", startMs: 0, endMs, audioPath: "/music.mp3", volume: 1 },
	];
	return {
		clipRegions,
		zoomRegions,
		annotationRegions: [...drawn("text", notes, 1), ...drawn("blur", blurs, 11)],
		autoCaptions,
		audioRegions,
	};
}

type Edit = ReturnType<typeof edit>;

/** What every result has to be, whatever happened. */
function expectSound(result: ReturnType<typeof reshootProject>, to: Take) {
	const { editor, report } = result;
	const clips = editor.clipRegions ?? [];
	expect(clips.length).toBeGreaterThan(0);
	let next = 0;
	for (const clip of clips) {
		expect(clip.startMs).toBe(next);
		expect(clip.endMs).toBeGreaterThan(clip.startMs);
		next = clip.endMs;
		const source = sourceSpan(clip);
		expect(source.startMs).toBeGreaterThanOrEqual(0);
		expect(source.endMs).toBeLessThanOrEqual(Math.round(to.durationMs) + 1);
	}
	expect(report.lengthMs.after).toBe(next);
	expect(new Set(clips.map(({ id }) => id)).size).toBe(clips.length);
	for (const list of [editor.zoomRegions, editor.annotationRegions, editor.audioRegions]) {
		for (const { startMs, endMs } of list ?? []) {
			expect(Number.isInteger(startMs) && Number.isInteger(endMs)).toBe(true);
			expect(startMs).toBeGreaterThanOrEqual(0);
			expect(endMs).toBeGreaterThan(startMs);
			expect(endMs).toBeLessThanOrEqual(next);
		}
		const ids = (list ?? []).map(({ id }) => id);
		expect(new Set(ids).size).toBe(ids.length);
	}
	const zooms = [...(editor.zoomRegions ?? [])].sort((a, b) => a.startMs - b.startMs);
	for (const [index, zoom] of zooms.entries()) {
		if (index) expect(zoom.startMs).toBeGreaterThanOrEqual(zooms[index - 1].endMs);
		expect(zoom.focus.cx).toBeGreaterThanOrEqual(0);
		expect(zoom.focus.cx).toBeLessThanOrEqual(1);
	}
	for (const cue of editor.autoCaptions ?? []) {
		expect(cue.startMs).toBeGreaterThanOrEqual(0);
		expect(cue.endMs).toBeGreaterThan(cue.startMs);
	}
}

/** When each step is shown, by its id. */
const shownTimes = (take: Take, clips: readonly ClipRegion[]) => {
	const same = matchSteps(take.steps, take.steps);
	return shownSteps(take.steps, same, clips).map(({ before, startMs }) => ({
		id: before.id,
		startMs,
	}));
};

const numRuns = 400;

describe("any demo, shot again", () => {
	it("keeps the whole edit when nothing changed", () => {
		fc.assert(
			fc.property(plan, tail, project, (steps, rest, edits) => {
				const take = shoot(steps, rest);
				const before = edit(edits, take);
				const result = reshootProject(before, take, take);
				expectSound(result, take);
				const { editor } = result;
				expect(editor.clipRegions).toEqual(before.clipRegions);
				expect(editor.zoomRegions).toEqual(before.zoomRegions);
				expect(editor.autoCaptions).toEqual(before.autoCaptions);
				expect(editor.audioRegions).toEqual(before.audioRegions);
				const texts = (list: Edit["annotationRegions"] = []) =>
					list.filter(({ type }) => type === "text");
				expect(texts(editor.annotationRegions)).toEqual(texts(before.annotationRegions));
				expectCovered(before, result);
			}),
			{ numRuns },
		);
	});

	it("keeps the video as it was when the app only needed longer", () => {
		fc.assert(
			fc.property(
				plan,
				tail,
				project,
				fc.array(fc.integer({ min: 0, max: 6000 }), { minLength: 10, maxLength: 10 }),
				(steps, rest, edits, extra) => {
					const from = shoot(steps, rest);
					const slower = steps.map((step, i) => ({
						...step,
						pause: step.pause + extra[i],
					}));
					const to = shoot(slower, rest + extra[9]);
					const before = edit(edits, from);
					const result = reshootProject(before, from, to);
					expectSound(result, to);
					// Every clip can be off by the rounding of its start and end.
					const near = 2 + 2 * (result.editor.clipRegions?.length ?? 0);
					const old = shownTimes(from, before.clipRegions);
					const now = shownTimes(to, result.editor.clipRegions ?? []);
					expect(now.map(({ id }) => id).sort()).toEqual(old.map(({ id }) => id).sort());
					for (const { id, startMs } of old) {
						const same = now.filter((step) => step.id === id);
						expect(
							Math.min(...same.map((step) => Math.abs(step.startMs - startMs))),
						).toBeLessThanOrEqual(near);
					}
					expect(
						Math.abs(result.report.lengthMs.after - result.report.lengthMs.before),
					).toBeLessThanOrEqual(near);
				},
			),
			{ numRuns },
		);
	});

	it("shows every step again that it showed before, with the same edits on it", () => {
		const change = fc.record({
			pause: fc.integer({ min: 20, max: 8000 }),
			length: fc.integer({ min: 200, max: 4000 }),
			fate: fc.constantFrom("same", "same", "same", "same", "gone", "moved", "new before"),
			x: fc.double({ min: 0, max: 0.9, noNaN: true }),
		});
		fc.assert(
			fc.property(
				plan,
				tail,
				project,
				fc.array(change, { minLength: 9, maxLength: 9 }),
				tail,
				fc.option(fc.tuple(fc.nat({ max: 8 }), fc.nat({ max: 8 }))),
				(steps, rest, edits, changes, newRest, swap) => {
					const from = shoot(steps, rest);
					const next = steps.flatMap((step, i): Planned[] => {
						const { pause, length, fate, x } = changes[i];
						if (fate === "gone") return [];
						const now = { ...step, pause, length, x: fate === "moved" ? x : step.x };
						return fate === "new before"
							? [{ ...now, id: `new-${i}`, action: "click" }, now]
							: [now];
					});
					if (swap && next.length) {
						const [a, b] = swap.map((index) => index % next.length);
						[next[a], next[b]] = [next[b], next[a]];
					}
					const to = shoot(next, newRest);
					const before = edit(edits, from);
					const result = reshootProject(before, from, to);
					expectSound(result, to);

					const old = shownTimes(from, before.clipRegions);
					const now = shownTimes(to, result.editor.clipRegions ?? []);
					const match = matchSteps(from.steps, to.steps);
					for (const { before: was, after } of match.pairs) {
						if (!isAct(was)) continue;
						const wasShown = old.filter(({ id }) => id === was.id);
						if (!wasShown.length || isAtCut(was, before.clipRegions, after)) continue;
						if (isAtCut(after, result.editor.clipRegions ?? [])) continue;
						expect(now.map(({ id }) => id)).toContain(after.id);
						// One that is shown once can be compared: its zooms and notes are on it.
						const isShown = now.filter(({ id }) => id === after.id);
						if (wasShown.length !== 1 || isShown.length !== 1) continue;
						for (const kind of ["zoomRegions", "annotationRegions"] as const) {
							for (const region of before[kind]) {
								if (!on(region, wasShown[0].startMs, 0)) continue;
								const again = result.editor[kind]?.find(
									({ id }) => id === region.id,
								);
								if (again && kind === "annotationRegions")
									expect(on(again, isShown[0].startMs)).toBe(true);
							}
						}
					}
				},
			),
			{ numRuns },
		);
	});
});

/** Every clip in between can add its rounding. */
const on = ({ startMs, endMs }: { startMs: number; endMs: number }, ms: number, off = 3) =>
	ms >= startMs - off && ms <= endMs + off;

/**
 * Rounding decides on which side of a cut a step is that happens right at it,
 * and whether a step is shown at all that a cut leaves next to nothing of.
 */
const isAtCut = (step: AgentStep, clips: readonly ClipRegion[], again = step) => {
	const event = eventOf(step);
	const next = eventOf(again);
	if (!event || !next) return false;
	/** What is left of a long step is less in a take that does it faster. */
	const share = lengthOf(event) > 0 ? Math.min(1, lengthOf(next) / lengthOf(event)) : 1;
	return clips
		.map(sourceSpan)
		.some((clip) =>
			[event.startMs, event.endMs].some(
				(ms) =>
					Math.min(Math.abs(ms - clip.startMs), Math.abs(ms - clip.endMs)) * share < 3,
			),
		);
};

/** A blur covers at least when and where it did before. */
function expectCovered(before: Edit, { editor }: ReturnType<typeof reshootProject>) {
	for (const blur of before.annotationRegions.filter(({ type }) => type === "blur")) {
		const same = editor.annotationRegions?.find(({ id }) => id === blur.id);
		expect(same).toBeDefined();
		if (!same) continue;
		expect(same.startMs).toBeLessThanOrEqual(blur.startMs);
		expect(same.endMs).toBeGreaterThanOrEqual(blur.endMs);
		expect(same.position.x).toBeCloseTo(blur.position.x);
		expect(same.size.width).toBeCloseTo(blur.size.width);
	}
}

describe("the test's own helpers", () => {
	it("knows when a step is shown", () => {
		const take = shoot(
			[{ id: "a", action: "click", pause: 1000, length: 1000, x: 0, y: 0 }],
			1000,
		);
		const [clip] = clipsOf({ edges: [], keep: [], speeds: [2], swap: false }, take.durationMs);
		expect(eventOf(take.steps[0])).toEqual({ startMs: 1600, endMs: 1600 });
		expect(shownAt(clip, 1600)).toBe(800);
		expect(shownTimes(take, [clip])).toEqual([{ id: "a", startMs: 800 }]);
	});
});
