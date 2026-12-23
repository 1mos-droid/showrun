import type { AgentStep } from "../../../shared/agentSteps";
import type { ClipRegion, CropRegion } from "../types";
import { type NewCut, shownAt, sourceSpan } from "./mapClips";
import { follow, type MapPart } from "./mapTake";
import { eventOf, isAct, type StepMatch } from "./matchSteps";
import type { ReshootNote } from "./report";
import { clamp, lengthOf, type Span } from "./spans";

// What an edit needs to know to follow its step into the new video.

/** A step as the old finished video shows it. */
export type ShownStep = Span & {
	before: AgentStep;
	/** The same step in the new take. Missing when it is gone. */
	after?: AgentStep;
	/** It is done earlier or later now, so its edits go there with it. */
	moved?: true;
};

export type Context = {
	steps: readonly ShownStep[];
	parts: readonly MapPart[];
	oldClips: readonly ClipRegion[];
	cut: NewCut;
	/** Where the old and the new finished video end. */
	oldEndMs: number;
	newEndMs: number;
	crop: CropRegion;
	notes: ReshootNote[];
};

/** An edit has to stay at least this long to be worth keeping. */
const SHORTEST_MS = 200;

const overlaps = (a: Span, b: Span) => a.startMs <= b.endMs && b.startMs <= a.endMs;

/** The steps that the old video shows, at every time it shows them. */
export function shownSteps(
	steps: readonly AgentStep[],
	match: StepMatch,
	clips: readonly ClipRegion[],
): ShownStep[] {
	const pairs = new Map(match.pairs.map(({ before, after }) => [before, after]));
	const moved = new Map(match.moved.map(({ before, after }) => [before, after]));
	return steps.filter(isAct).flatMap((before) => {
		const event = eventOf(before);
		if (!event) return [];
		return clips.flatMap((clip): ShownStep[] => {
			const source = sourceSpan(clip);
			const isShown =
				lengthOf(event) > 0
					? event.startMs < source.endMs && event.endMs > source.startMs
					: event.startMs >= source.startMs && event.startMs < source.endMs;
			if (!isShown) return [];
			const at = (ms: number) => shownAt(clip, clamp(ms, source.startMs, source.endMs));
			const after = pairs.get(before) ?? moved.get(before);
			return [
				{
					startMs: at(event.startMs),
					endMs: at(event.endMs),
					before,
					...(after ? { after } : {}),
					...(moved.has(before) ? { moved: true } : {}),
				},
			];
		});
	});
}

/** When the new video shows a moment of the new take, or null when it is cut out. */
export function shownNow({ clips }: NewCut, sourceMs: number): number | null {
	const clip = clips.find((each) => {
		const { startMs, endMs } = sourceSpan(each);
		return sourceMs >= startMs - 1 && sourceMs <= endMs + 1;
	});
	return clip ? clamp(shownAt(clip, sourceMs), clip.startMs, clip.endMs) : null;
}

/** When the new video shows a step, or null when it doesn't. */
export function stepNow({ after }: ShownStep, cut: NewCut): number | null {
	const event = after && eventOf(after);
	return event ? shownNow(cut, event.startMs) : null;
}

/** The steps that happen while an edit is shown. */
export const stepsDuring = (span: Span, { steps }: Context) =>
	steps.filter((step) => overlaps(step, span));

/** When an edit has to be shown in the new video, or null when what it was about is gone. */
export function timeOf(span: Span, context: Context): Span | null {
	const during = stepsDuring(span, context);
	const left = during.filter(({ after }) => after);
	if (during.length && !left.length) return null;

	if (left.length && left.every(({ moved }) => moved)) {
		const [first] = left;
		const now = stepNow(first, context.cut);
		if (now === null) return null;
		const startMs = clamp(
			Math.round(now + span.startMs - first.startMs),
			0,
			Math.max(0, context.newEndMs - SHORTEST_MS),
		);
		const endMs = Math.min(startMs + Math.round(lengthOf(span)), context.newEndMs);
		return endMs > startMs ? { startMs, endMs } : null;
	}

	const { timeline } = context.cut;
	const startMs = Math.round(follow(timeline, span.startMs, "start"));
	const endMs = Math.round(follow(timeline, span.endMs, "end"));
	const shortest = Math.min(SHORTEST_MS, lengthOf(span) / 2);
	return endMs - startMs >= Math.max(1, shortest) ? { startMs, endMs } : null;
}

/** Whether both places are the same, as far as anyone can see. */
export const hardlyMoved = ({ x, y }: { x: number; y: number }) => Math.hypot(x, y) < 0.004;
