import type {
	AgentStep,
	AgentStepBox,
	AgentStepPoint,
	PlannedStep,
} from "../../../src/shared/agentSteps";
import { runTesseract, type ScreenLine, type TextBox } from "../screenText";
import type { Target } from "./findTarget";
import {
	type Edges,
	edgesOf,
	type Look,
	lookOf,
	matchAt,
	type Overview,
	overviewOf,
	resize,
} from "./looks";
import { readerOf } from "./screenNow";
import type { GrayPicture } from "./videoPictures";

// What the last take showed at each step: what the step was on, to find it
// again, and how the whole screen looked, to tell when the app is ready for it.

type Size = { width: number; height: number };

export type OldStep = {
	/** What it was on, for a step on a place. */
	target?: Target;
	/** Where a drag ended. */
	to?: Target;
	/** The whole screen right before it did something. A step that is new has none. */
	screen?: Overview;
};

export type OldTake = {
	/** The steps of the last take in their order, then those that are new. */
	steps: ReadonlyMap<string, OldStep>;
	/** The screen at the end. */
	last?: Overview;
	/** The labels that were on the screen right before a step. */
	labels(id: string): Promise<ScreenLine[]>;
};

/** Just before the button went down, when the app has not reacted yet. */
const BEFORE_PRESS_MS = 20;

/** When a step does something. A move has done it once the pointer is there. */
function actsAt(step: AgentStep): number {
	if (step.action === "click" || step.action === "drag") return step.pressMs ?? step.startMs;
	return step.action === "move" ? step.endMs : step.startMs;
}

const inPoints = (box: AgentStepBox, size: Size): TextBox => ({
	x: box.x * size.width,
	y: box.y * size.height,
	width: box.width * size.width,
	height: box.height * size.height,
});

/**
 * What a planned step is on, in points of a recording this large, without how
 * it looked. A label only belongs to where a step begins.
 */
export function targetOf(step: PlannedStep, size?: Size, withLabel = true): Target {
	const { at, box, near, nearText, label } = step;
	return {
		...(at && size ? { at: { x: at.cx * size.width, y: at.cy * size.height } } : {}),
		...(withLabel && label ? { label } : {}),
		...(withLabel && box && size ? { box: inPoints(box, size) } : {}),
		...(withLabel && near && size
			? { near: { text: near.text, ...inPoints(near.box, size) } }
			: {}),
		...(withLabel && nearText ? { nearText } : {}),
		looks: [],
		...(size ? { size } : {}),
	};
}

/** How a target looked at the moment it was used, and before the pointer was over it. */
function looksOf({ at, box }: Target, before: Edges, acting: Edges): Look[] {
	if (!at) return [];
	const last = lookOf(acting, at, box);
	if (before === acting || !last) return last ? [last] : [];
	const first = lookOf(before, at, box);
	// A menu may only open while the pointer is on its way. What was there
	// before isn't the target then.
	const isSameThing = first && matchAt(last, before, last.box.x, last.box.y).score > 0.6;
	return isSameThing ? [first, last] : [last];
}

const samePoint = (a?: AgentStepPoint, b?: AgentStepPoint) => a?.cx === b?.cx && a?.cy === b?.cy;

export async function readOldTake(
	{ steps, durationMs }: { steps: readonly AgentStep[]; durationMs: number },
	plan: readonly PlannedStep[],
	{
		pictures,
		size,
		read = (picture) => readerOf(picture, runTesseract)(),
		onProgress,
	}: {
		/** The pictures of the take at these moments, in order. */
		pictures(timesMs: number[]): AsyncIterable<GrayPicture>;
		/** How large the recorded part of the desktop was, in points. */
		size: Size;
		/** Reads the labels in a picture. */
		read?(picture: GrayPicture): Promise<ScreenLine[]>;
		onProgress?(done: number, total: number): void;
	},
): Promise<OldTake> {
	const planned = new Map(plan.map((step) => [step.id, step]));
	type Job = { step: AgentStep; before?: Edges };
	/** `pointed` is a step whose target someone pointed at in the picture of this moment. */
	const moments: { ms: number; job?: Job; pointed?: PlannedStep; isLast: boolean }[] = [];
	for (const step of plan)
		if (step.at && step.seenMs !== undefined)
			moments.push({ ms: step.seenMs, pointed: step, isLast: false });
	for (const step of steps) {
		if (step.action === "chapter") continue;
		const job: Job = { step };
		const acts = actsAt(step) - BEFORE_PRESS_MS;
		if (acts > step.startMs) moments.push({ ms: step.startMs, job, isLast: false });
		moments.push({ ms: Math.max(step.startMs, acts), job, isLast: true });
	}
	moments.push({ ms: durationMs, isLast: true });
	moments.sort((a, b) => a.ms - b.ms);
	const found = new Map<string, OldStep>();
	const pointedAt = new Map<string, OldStep>();
	let last: Overview | undefined;
	let next = 0;
	for await (const picture of pictures(moments.map(({ ms }) => ms))) {
		const { job, pointed, isLast } = moments[next++];
		const edges = edgesOf(resize(picture, size));
		const nearLookOf = ({ near }: Target) => (near && lookOf(edges, near, near)) || undefined;
		if (pointed) {
			const target = targetOf(pointed, size);
			target.looks = looksOf(target, edges, edges);
			target.nearLook = nearLookOf(target);
			const to = pointed.to && targetOf({ ...pointed, at: pointed.to }, size, false);
			if (to) to.looks = looksOf(to, edges, edges);
			pointedAt.set(pointed.id, { target, ...(to ? { to } : {}) });
		} else if (!job) last = overviewOf(edges);
		else if (!isLast) job.before = edges;
		else {
			const { step, before = edges } = job;
			const wanted = planned.get(step.id) ?? step;
			const target = targetOf(wanted, size);
			const to = wanted.to && targetOf({ ...wanted, at: wanted.to }, size, false);
			// A step that is meant for something else now doesn't look as it did.
			const isChanged = wanted.label !== step.label || !samePoint(wanted.at, step.at);
			if (!isChanged) {
				target.looks = looksOf(target, before, edges);
				target.nearLook = nearLookOf(target);
			}
			if (to && samePoint(wanted.to, step.to)) to.looks = looksOf(to, before, before);
			found.set(step.id, {
				screen: overviewOf(edges),
				...(target.at || target.label ? { target } : {}),
				...(to ? { to } : {}),
			});
		}
		onProgress?.(next, moments.length);
	}
	for (const step of plan) {
		const was = found.get(step.id);
		const pointed = pointedAt.get(step.id);
		if (pointed) found.set(step.id, { ...was, ...pointed });
		else if (!was && (step.at || step.label))
			found.set(step.id, { target: targetOf(step, size) });
	}
	return {
		steps: found,
		...(last ? { last } : {}),
		async labels(id) {
			const moment =
				moments.find(({ pointed }) => pointed?.id === id) ??
				moments.find(({ job, isLast }) => isLast && job?.step.id === id);
			if (moment)
				for await (const picture of pictures([moment.ms]))
					return read(resize(picture, size));
			return [];
		},
	};
}
