import type { AgentStepPoint, PlannedStep } from "../../src/shared/agentSteps";
import { normalizeText } from "../agent/screenText";
import type { ScriptStep } from "./demoScript";

// Which step of a script is which step of the take that its look was made for.
// Showrun knows where those were and how they looked, and the edits are on them.

const sameText = (a?: string, b?: string) =>
	a !== undefined && b !== undefined && normalizeText(a) === normalizeText(b);

/** A script says places in hundredths of a percent. */
const samePlace = (a?: AgentStepPoint, b?: AgentStepPoint) =>
	a !== undefined && b !== undefined && Math.hypot(a.cx - b.cx, a.cy - b.cy) < 0.001;

const isClickLike = (a: PlannedStep, b: PlannedStep) =>
	(a.button ?? "left") === (b.button ?? "left") && (a.count ?? 1) === (b.count ?? 1);

/** How likely both are the same step: 0 for not at all. */
function likeness(script: ScriptStep, old: PlannedStep): number {
	if (script.action !== old.action) return 0;
	const noted = sameText(script.note, old.note) ? 1 : 0;
	switch (script.action) {
		case "type":
			if (script.secret || old.secret) return (script.secret && old.secret ? 4 : 1) + noted;
			return (script.text === old.text ? 4 : 1) + noted;
		case "keys":
			return (script.keys?.toLowerCase() === old.keys?.toLowerCase() ? 4 : 1) + noted;
		case "chapter":
			return 1 + 3 * noted;
		case "focus_window":
			return (sameText(script.window?.title, old.window?.title) ? 4 : 1) + noted;
		case "wait":
			return 1 + noted;
		case "navigate":
			return (script.value === old.value ? 4 : 1) + noted;
		case "scroll":
			return (Math.sign(script.dy ?? 0) === Math.sign(old.dy ?? 0) ? 3 : 1) + noted;
		default: {
			if (!isClickLike(script, old)) return 0.5 + noted;
			const beside = script.nearText
				? sameText(script.nearText, old.near?.text)
					? 1
					: -1
				: 0;
			if (sameText(script.label, old.label)) return 5 + beside + noted;
			if (script.selector && script.selector === old.selector) return 5 + noted;
			if (samePlace(script.at, old.at)) return 5 + noted;
			// The button has another name now, or it is another button.
			return ((script.label === undefined) === (old.label === undefined) ? 1 : 0.5) + noted;
		}
	}
}

/** What the old take knows about a step that its script still means in the same way. */
function withOld(step: ScriptStep, old: PlannedStep): ScriptStep {
	const { id } = old;
	const { nearText, ...rest } = step;
	const isSame =
		sameText(step.label, old.label) ||
		(!step.label && (step.at ? samePlace(step.at, old.at) : true));
	if (isSame) {
		const { label, box, near, at, seenMs, to } = old;
		const movesNear = nearText && !sameText(nearText, near?.text);
		return {
			...rest,
			id,
			...(label ? { label } : {}),
			...(at ? { at } : {}),
			...(box ? { box } : {}),
			...(near && !movesNear ? { near } : {}),
			...(movesNear ? { nearText } : {}),
			...(seenMs === undefined ? {} : { seenMs }),
			...(step.to && samePlace(step.to, old.to) ? { to } : {}),
		};
	}
	// Under another name it is still most likely where it was.
	const at = step.at ?? old.at;
	return { ...step, id, ...(at ? { at } : {}) };
}

/**
 * The steps of a script with what the old take knows about them. Its order
 * counts: as many as possible stay the step they were, and the others are new.
 */
export function planFromScript(
	script: readonly ScriptStep[],
	old: readonly PlannedStep[],
): ScriptStep[] {
	// best[i][j]: the most likeness that script[i…] and old[j…] can have.
	const best = Array.from({ length: script.length + 1 }, () =>
		new Array<number>(old.length + 1).fill(0),
	);
	const alike = script.map((a) => old.map((b) => likeness(a, b)));
	for (let i = script.length - 1; i >= 0; i--)
		for (let j = old.length - 1; j >= 0; j--)
			best[i][j] = Math.max(
				best[i + 1][j],
				best[i][j + 1],
				alike[i][j] > 0 ? alike[i][j] + best[i + 1][j + 1] : 0,
			);
	const plan: ScriptStep[] = [];
	const taken = new Set(old.map(({ id }) => id));
	/** The look may come from a script as well, whose steps had the same ids. */
	const asNew = (step: ScriptStep) => {
		let { id } = step;
		while (taken.has(id)) id = `${id}+`;
		return { ...step, id };
	};
	let j = 0;
	for (const [i, step] of script.entries()) {
		const isPairNow = () => alike[i][j] > 0 && best[i][j] === alike[i][j] + best[i + 1][j + 1];
		while (j < old.length && !isPairNow() && best[i][j] === best[i][j + 1]) j++;
		const isPair = j < old.length && isPairNow();
		plan.push(isPair ? withOld(step, old[j++]) : asNew(step));
	}
	return plan;
}

/** The variable that holds a private text of a script. */
export const privateVariable = (name: string) =>
	`SHOWRUN_TEXT_${name.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
