import type { AgentStep } from "../../../shared/agentSteps";
import type { Span } from "./spans";

// Which step of a new take is which step of the old one. A demo that was shot
// again keeps its steps' ids. Two takes recorded on their own are compared by
// what each step does.

export type StepPair = { before: AgentStep; after: AgentStep };

export type StepMatch = {
	/** The same step in both takes, in order. */
	pairs: StepPair[];
	/** The same step too, but done earlier or later now. Also in `removed` and `added`. */
	moved: StepPair[];
	/** Only in the old take, at least at that place. */
	removed: AgentStep[];
	/** Only in the new take, at least at that place. */
	added: AgentStep[];
};

/** The moment or stretch of a step that edits line up with. A chapter has none. */
export function eventOf(step: AgentStep): Span | null {
	switch (step.action) {
		case "chapter":
			return null;
		case "click": {
			const pressMs = step.pressMs ?? step.endMs;
			return { startMs: pressMs, endMs: pressMs };
		}
		case "drag":
			return { startMs: step.pressMs ?? step.startMs, endMs: step.endMs };
		default:
			return { startMs: step.startMs, endMs: step.endMs };
	}
}

/** Whether a step does something to the app, so that edits can be about it. */
export const isAct = ({ action }: AgentStep) => action !== "chapter" && action !== "wait";

export const sameText = (a: string | undefined, b: string | undefined) =>
	plain(a) !== "" && plain(a) === plain(b);

const plain = (text = "") => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** How far apart two steps are on screen, as a fraction of its width or height. */
function distance({ at: a }: AgentStep, { at: b }: AgentStep) {
	return a && b ? Math.hypot(a.cx - b.cx, a.cy - b.cy) : undefined;
}

/** Further apart than this, a step without a label is another step. */
const NEAR = 0.1;
/** Another label at the very same place is most likely the same button, renamed. */
const SAME_PLACE = 0.03;

/** How likely two steps are the same one: 0 for not at all. */
function likeness(before: AgentStep, after: AgentStep, idsLast: boolean): number {
	if (idsLast && before.id === after.id) return 100;
	if (before.action !== after.action) return 0;
	const noted = sameText(before.note, after.note) ? 2 : 0;
	const away = distance(before, after);
	const close = away === undefined ? 0 : Math.max(0, 1 - away / NEAR);
	switch (before.action) {
		case "type":
			if (before.secret && after.secret) return 3 + noted;
			return (before.text === after.text ? 4 : 1.5) + noted;
		case "keys":
			return before.keys === after.keys ? 4 + noted : noted;
		case "wait":
			return 0.5 + noted;
		case "focus_window":
			if (sameText(before.window?.title, after.window?.title)) return 3 + noted;
			return sameText(before.window?.app, after.window?.app) ? 2 + noted : noted;
		case "scroll": {
			const same = (a = 0, b = 0) => Math.sign(a) === Math.sign(b);
			const direction = same(before.dx, after.dx) && same(before.dy, after.dy);
			return (direction ? 1.5 + close : 0) + noted;
		}
		case "select":
		case "navigate":
			if (before.selector !== after.selector) return noted;
			return (before.value === after.value ? 4 : 2) + noted;
		default: {
			if (sameText(before.label, after.label)) return 4 + close + noted;
			if (before.selector && before.selector === after.selector) return 4 + noted;
			if (before.label && after.label) {
				const renamed = !idsLast && away !== undefined && away <= SAME_PLACE;
				return (renamed ? 1 : 0) + noted;
			}
			return (close ? 1 + close : 0) + noted;
		}
	}
}

/**
 * Pairs the steps of two takes. The order is kept: of steps that swapped
 * places, as many as possible stay paired, and the others count as moved.
 */
export function matchSteps(
	allBefore: readonly AgentStep[],
	allAfter: readonly AgentStep[],
): StepMatch {
	const before = allBefore.filter(eventOf);
	const after = allAfter.filter(eventOf);
	const known = new Set(before.map(({ id }) => id));
	const shared = after.filter(({ id }) => known.has(id)).length;
	// Steps read from clicks are numbered, so a single id can be the same by chance.
	const idsLast = shared > 0 && shared * 2 >= Math.min(before.length, after.length);

	// best[i][j]: the most likeness that before[i…] and after[j…] can have.
	const best = Array.from({ length: before.length + 1 }, () =>
		new Array<number>(after.length + 1).fill(0),
	);
	const alike = before.map((a) => after.map((b) => likeness(a, b, idsLast)));
	for (let i = before.length - 1; i >= 0; i--)
		for (let j = after.length - 1; j >= 0; j--)
			best[i][j] = Math.max(
				best[i + 1][j],
				best[i][j + 1],
				alike[i][j] > 0 ? alike[i][j] + best[i + 1][j + 1] : 0,
			);

	const match: StepMatch = { pairs: [], moved: [], removed: [], added: [] };
	let [i, j] = [0, 0];
	while (i < before.length && j < after.length) {
		if (alike[i][j] > 0 && best[i][j] === alike[i][j] + best[i + 1][j + 1])
			match.pairs.push({ before: before[i++], after: after[j++] });
		else if (best[i][j] === best[i + 1][j]) match.removed.push(before[i++]);
		else match.added.push(after[j++]);
	}
	match.removed.push(...before.slice(i));
	match.added.push(...after.slice(j));

	if (idsLast) {
		const left = new Map(match.added.map((step) => [step.id, step]));
		for (const step of match.removed) {
			const now = left.get(step.id);
			if (now) match.moved.push({ before: step, after: now });
		}
	}
	return match;
}
