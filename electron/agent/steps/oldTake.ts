import type { AgentStep, AgentStepBox, PlannedStep } from "../../../src/shared/agentSteps";
import type { TextBox } from "../screenText";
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
import type { GrayPicture } from "./videoPictures";

// What the last take showed at each step: what the step was on, to find it
// again, and how the whole screen looked, to tell when the app is ready for it.

type Size = { width: number; height: number };

export type OldStep = {
	/** What it was on, for a step on a place. */
	target?: Target;
	/** Where a drag ended. */
	end?: Target;
	/** The screen when the step began. */
	before: Overview;
	/** The screen right before it did something. */
	acting: Overview;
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

/** The places of a planned step in points of a recording this large, without how they looked. */
export function targetOf(step: PlannedStep, size?: Size): Target {
	const { at, box, near, label } = step;
	return {
		...(at && size ? { at: { x: at.cx * size.width, y: at.cy * size.height } } : {}),
		...(label ? { label } : {}),
		...(box && size ? { box: inPoints(box, size) } : {}),
		...(near && size ? { near: { text: near.text, ...inPoints(near.box, size) } } : {}),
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

export async function readOldSteps(
	steps: readonly AgentStep[],
	plan: readonly PlannedStep[],
	{
		pictures,
		size,
		onProgress,
	}: {
		/** The pictures of the take at these moments, in order. */
		pictures(timesMs: number[]): AsyncIterable<GrayPicture>;
		/** How large the recorded part of the desktop was, in points. */
		size: Size;
		onProgress?(done: number, total: number): void;
	},
): Promise<Map<string, OldStep>> {
	const planned = new Map(plan.map((step) => [step.id, step]));
	type Job = { step: AgentStep; before?: Edges };
	const moments: { ms: number; job: Job; isLast: boolean }[] = [];
	for (const step of steps) {
		if (step.action === "chapter") continue;
		const job: Job = { step };
		const acts = actsAt(step) - BEFORE_PRESS_MS;
		if (acts > step.startMs) moments.push({ ms: step.startMs, job, isLast: false });
		moments.push({ ms: Math.max(step.startMs, acts), job, isLast: true });
	}
	moments.sort((a, b) => a.ms - b.ms);
	const found = new Map<string, OldStep>();
	let next = 0;
	for await (const picture of pictures(moments.map(({ ms }) => ms))) {
		const { job, isLast } = moments[next++];
		const edges = edgesOf(resize(picture, size));
		if (!isLast) {
			job.before = edges;
			continue;
		}
		const { step, before = edges } = job;
		const overviews = { before: overviewOf(before), acting: overviewOf(edges) };
		const plan = planned.get(step.id) ?? step;
		if (!plan.at) {
			found.set(step.id, overviews);
			onProgress?.(next, moments.length);
			continue;
		}
		const target = targetOf(plan, size);
		target.looks = looksOf(target, before, edges);
		const nearLook = target.near && lookOf(edges, target.near, target.near);
		if (nearLook) target.nearLook = nearLook;
		const end = plan.to && targetOf({ ...plan, at: plan.to, box: undefined }, size);
		if (end) {
			delete end.label;
			delete end.near;
			end.looks = looksOf(end, before, before);
		}
		found.set(step.id, { ...overviews, target, ...(end ? { end } : {}) });
		onProgress?.(next, moments.length);
	}
	return found;
}
