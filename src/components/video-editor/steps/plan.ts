import {
	type AgentStep,
	type AgentStepAction,
	type AgentStepsFile,
	newStepId,
	type PlannedStep,
	planNextTake,
} from "../../../shared/agentSteps";
import { parseChord } from "../../../shared/keyChord";
import { applyStepsChange, type TakeStepsChange } from "../../../shared/takeSteps";
import { shownAt, sourceSpan } from "../reshoot/mapClips";
import type { ClipRegion } from "../types";

// What the next take does, beside what this one did. Every change comes out as
// the few things to save. Chapters and notes are only words, so changing them
// changes this take too, while its steps stay what they were.

export type StepRow = {
	/** What the next take does. For a step that was taken out, what it did. */
	step: PlannedStep;
	/** The same step in this take. A new one has none. */
	done?: AgentStep;
	state: "same" | "changed" | "new" | "removed";
};

/** The next take if nobody had changed anything. */
const again = (file: AgentStepsFile) => planNextTake({ ...file, next: undefined });

const isChapter = ({ action }: PlannedStep) => action === "chapter";

/** Whether two values say the same, whatever the order of their parts. */
function isSame(a: unknown, b: unknown): boolean {
	if (typeof a !== "object" || typeof b !== "object" || !a || !b) return a === b;
	const [left, right] = [a as Record<string, unknown>, b as Record<string, unknown>];
	return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) =>
		isSame(left[key], right[key]),
	);
}

/** Whether two steps do the same. Notes are only words. */
const doesSame = (a: PlannedStep, b: PlannedStep) =>
	isSame({ ...a, note: undefined }, { ...b, note: undefined });

const isSamePlan = (a: readonly PlannedStep[], b: readonly PlannedStep[]) =>
	a.length === b.length && a.every((step, index) => doesSame(step, b[index]));

/** Whether the next take does something else than this one did. */
export const isChanged = (file: AgentStepsFile) => !isSamePlan(planNextTake(file), again(file));

/** The next take's steps in order, with those that were taken out where they used to be. */
export function planRows(file: AgentStepsFile): StepRow[] {
	const done = new Map(file.steps.map((step) => [step.id, step]));
	const before = new Map(again(file).map((step) => [step.id, step]));
	const rows = planNextTake(file).map((step): StepRow => {
		const [was, took] = [before.get(step.id), done.get(step.id)];
		if (!was || !took) return { step, state: "new" };
		return { step, done: took, state: doesSame(step, was) ? "same" : "changed" };
	});
	const planned = new Set(rows.map(({ step }) => step.id));
	for (const [index, step] of file.steps.entries()) {
		if (planned.has(step.id) || isChapter(step)) continue;
		const last = file.steps[index - 1]?.id;
		const place = rows.findIndex((row) => row.step.id === last) + 1;
		const was = before.get(step.id) ?? step;
		rows.splice(place, 0, { step: was, done: step, state: "removed" });
	}
	return rows;
}

/** What to save so that the next take does this. */
function save(
	file: AgentStepsFile,
	plan: PlannedStep[],
	chapters?: TakeStepsChange["chapters"],
): TakeStepsChange {
	const marked = chapters ? applyStepsChange(file, { chapters }) : file;
	return {
		...(chapters ? { chapters } : {}),
		next: isSamePlan(plan, again(marked)) ? null : plan,
	};
}

const chaptersOf = (file: AgentStepsFile) =>
	file.steps
		.filter(isChapter)
		.map(({ id, note = "", startMs }) => ({ id, note, startMs: Math.round(startMs) }));

/** When this take came to the part of the plan that begins with a step. */
function startOf(file: AgentStepsFile, plan: readonly PlannedStep[], index: number): number {
	const steps = file.steps.filter((step) => !isChapter(step));
	const done = new Map(steps.map((step) => [step.id, step.startMs]));
	for (const { id } of plan.slice(index)) {
		const startMs = done.get(id);
		if (startMs !== undefined) return Math.round(startMs);
	}
	return Math.round(Math.max(0, ...steps.map(({ endMs }) => endMs)));
}

/** Puts a step before another one, or at the end. It can be new. */
export function placeStep(
	file: AgentStepsFile,
	step: PlannedStep,
	before: string | null,
): TakeStepsChange {
	if (step.id === before) return {};
	const plan = planNextTake(file).filter(({ id }) => id !== step.id);
	const found = plan.findIndex(({ id }) => id === before);
	const index = found < 0 ? plan.length : found;
	plan.splice(index, 0, step);
	if (!isChapter(step)) return save(file, plan);
	const chapter = {
		id: step.id,
		note: step.note ?? "",
		startMs: startOf(file, plan, index + 1),
	};
	return save(file, plan, [...chaptersOf(file).filter(({ id }) => id !== step.id), chapter]);
}

/** Takes these chapters in place of all others. Each begins with a step of this take. */
export function setChapters(
	file: AgentStepsFile,
	chapters: readonly { title: string; startsWith: string }[],
): TakeStepsChange {
	const before = chaptersOf(file);
	const plan = planNextTake(file).filter((step) => !isChapter(step));
	const marks = chapters.flatMap(({ title, startsWith }) => {
		const index = file.steps.findIndex(({ id }) => id === startsWith);
		if (index < 0) return [];
		const startMs = Math.round(file.steps[index].startMs);
		const old = before.findIndex((chapter) => chapter.startMs === startMs);
		const id = old < 0 ? newStepId() : before.splice(old, 1)[0].id;
		// The next take may leave out the step that it begins with.
		const rest = file.steps.slice(index).filter((step) => !isChapter(step));
		const place = plan.findIndex((step) => rest.some((other) => other.id === step.id));
		plan.splice(place < 0 ? plan.length : place, 0, { id, action: "chapter", note: title });
		return [{ id, note: title, startMs }];
	});
	return save(file, plan, marks);
}

/** Puts a new step after another one, or first. */
export function addStep(
	file: AgentStepsFile,
	step: PlannedStep,
	after: string | null,
): TakeStepsChange {
	const rows = planRows(file);
	const index = rows.findIndex((row) => row.step.id === after);
	const next = rows.slice(index + 1).find(({ state }) => state !== "removed");
	return placeStep(file, step, next?.step.id ?? null);
}

/** Moves a step up or down by one. */
export function moveStep(file: AgentStepsFile, id: string, by: -1 | 1): TakeStepsChange {
	const plan = planNextTake(file);
	const from = plan.findIndex((step) => step.id === id);
	const to = from + by;
	if (from < 0 || to < 0 || to >= plan.length) return {};
	return placeStep(file, plan[from], (by < 0 ? plan[to] : plan[to + 1])?.id ?? null);
}

export function removeStep(file: AgentStepsFile, id: string): TakeStepsChange {
	const plan = planNextTake(file);
	const left = plan.filter((step) => step.id !== id);
	const chapters = chaptersOf(file);
	const kept = chapters.filter((chapter) => chapter.id !== id);
	return save(file, left, kept.length < chapters.length ? kept : undefined);
}

/** Makes a step do again what it did in this take. One that was taken out comes back. */
export function putBack(file: AgentStepsFile, id: string): TakeStepsChange {
	const was = again(file);
	const from = was.findIndex((step) => step.id === id);
	if (from < 0) return {};
	const plan = planNextTake(file);
	const place = plan.findIndex((step) => step.id === id);
	if (place >= 0) {
		const { note } = plan[place];
		plan.splice(place, 1, { ...was[from], ...(note ? { note } : {}) });
		return save(file, plan);
	}
	const places = new Map(plan.map((step, index) => [step.id, index]));
	const last = was
		.slice(0, from)
		.reverse()
		.find((step) => places.has(step.id));
	plan.splice(last ? (places.get(last.id) ?? 0) + 1 : 0, 0, was[from]);
	return save(file, plan);
}

/** Changes what a step does, or its note. What is undefined goes. */
export function changeStep(
	file: AgentStepsFile,
	id: string,
	{ note, ...change }: Partial<PlannedStep>,
): TakeStepsChange {
	const others = Object.entries(change);
	const changed = (step: PlannedStep) => {
		const all = Object.entries({ ...step, ...change });
		return Object.fromEntries(all.filter(([, value]) => value !== undefined)) as PlannedStep;
	};
	return {
		...(note === undefined ? {} : { notes: { [id]: note } }),
		...(others.length
			? save(
					file,
					planNextTake(file).map((step) => (step.id === id ? changed(step) : step)),
				)
			: {}),
	};
}

/** A step that someone adds, before it is filled in. */
export function newStep(action: AgentStepAction): PlannedStep {
	const id = newStepId();
	switch (action) {
		case "click":
			return { id, action, button: "left", count: 1 };
		case "scroll":
			return { id, action, dx: 0, dy: 3 };
		case "wait":
			return { id, action, durationMs: 1000 };
		default:
			return { id, action };
	}
}

/** What a step still needs before it can be done. */
export function missingIn(
	{ step, state }: StepRow,
	isWeb: boolean,
): "place" | "text" | "keys" | "window" | null {
	const isOnPlace = step.at !== undefined || step.selector !== undefined;
	switch (step.action) {
		case "click":
		case "move":
		case "drag":
			// This take did it outside the picture. The person is asked about that then.
			if (state === "same") return null;
			if (step.action === "drag" && !step.to && !step.toSelector) return "place";
			return isOnPlace || (!isWeb && step.label) ? null : "place";
		case "type":
			if (isWeb && !isOnPlace) return "place";
			return step.text || (step.secret && !isWeb) ? null : "text";
		case "keys":
			return isKeys(step.keys) ? null : "keys";
		case "focus_window":
			return step.window?.title ? null : "window";
		case "navigate":
			return step.value ? null : "text";
		default:
			return null;
	}
}

/** Whether some step can't be done yet. */
export const isUnfinished = (file: AgentStepsFile) =>
	planRows(file).some(
		(row) => row.state !== "removed" && missingIn(row, file.target?.kind === "web"),
	);

/** Whether Showrun knows how to press these. */
export function isKeys(keys = ""): boolean {
	try {
		return Boolean(parseChord(keys));
	} catch {
		return false;
	}
}

/** When a step of this take happens: a click when the button goes down. */
export const happensAt = ({ pressMs, startMs }: AgentStep) => pressMs ?? startMs;

/** When the finished video shows a moment of the recording, or null when that was cut out. */
export function shownMs(ms: number, clips: readonly ClipRegion[]): number | null {
	if (!clips.length) return ms;
	const clip = clips.find((each) => {
		const { startMs, endMs } = sourceSpan(each);
		return ms >= startMs && ms < endMs;
	});
	return clip ? shownAt(clip, ms) : null;
}

/** The step that this take shows at a moment, or the last one before it. */
export function stepAt({ steps }: AgentStepsFile, ms: number): string | null {
	// A jump to a step can end a frame before it.
	const begun = steps.filter((step) => !isChapter(step) && step.startMs <= ms + 40);
	return begun[begun.length - 1]?.id ?? null;
}

/**
 * When this take shows what a step is on. For a new one that is when the step
 * before it is done, right before the next one began.
 */
export function momentOf(file: AgentStepsFile, id: string, endMs: number): number {
	const steps = file.steps.filter((step) => !isChapter(step));
	const plan = planNextTake(file);
	const pointed = plan.find((step) => step.id === id)?.seenMs;
	if (pointed !== undefined) return pointed;
	const own = steps.find((step) => step.id === id);
	if (own) return Math.max(0, happensAt(own) - 20);
	const index = plan.findIndex((step) => step.id === id);
	const last = plan
		.slice(0, Math.max(0, index))
		.reverse()
		.map((step) => steps.findIndex((done) => done.id === step.id))
		.find((index) => index >= 0);
	const next = steps[last === undefined ? 0 : last + 1];
	return next ? Math.max(0, next.startMs - 20) : endMs;
}
