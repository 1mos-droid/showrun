import { eventOf } from "../../../src/components/video-editor/reshoot/matchSteps";
import type { Span } from "../../../src/components/video-editor/reshoot/spans";
import type { AgentStep } from "../../../src/shared/agentSteps";
import { changedTiles, type Overview, sameTiles } from "./looks";

// When an app is ready for the next step. After a click it opens a dialog or
// loads a page, and it may be faster or slower than in the last take. What
// changed on the screen back then tells what to wait for now.

/** What an app is waited for in the last take at most. */
const LONGEST_REACTION_MS = 10_000;

/** How long the app was busy after the step before, by the step's id. */
export function reactionTimes(
	steps: readonly AgentStep[],
	/** When nothing moved in the last take. */
	still: readonly Span[],
): Map<string, number> {
	const times = new Map<string, number>();
	let last = 0;
	for (const step of steps) {
		const event = eventOf(step);
		if (!event) continue;
		// Quiet until right before this step, but for the pointer setting off.
		const quiet = still.filter(({ startMs, endMs }) => startMs < step.startMs && endMs > last);
		const lastQuiet = quiet[quiet.length - 1];
		const isQuiet = lastQuiet && lastQuiet.endMs >= step.startMs - 150;
		const busyMs = (isQuiet ? lastQuiet.startMs : step.startMs) - last;
		times.set(step.id, Math.min(LONGEST_REACTION_MS, Math.max(0, busyMs)));
		last = event.endMs;
	}
	return times;
}

/** Fewer changed tiles than this are a caret, a hover or a clock. */
const FEW = 4;
/** This many are a dialog, a menu or another page. */
const MANY = 40;

export type Reaction =
	/** Nothing much is to change, or it looks as it did. */
	| "as before"
	/** About as much has changed, but it looks different. */
	| "different"
	/** Something has changed, or little was to change. */
	| "some"
	/** A dialog or a page was to appear, and nothing has happened. */
	| "none";

/** Compares what the last step changed on the screen, in the last take and now. */
export function reactionOf(
	/** The last take, right before the last step and right before this one. */
	old: { before: Overview; after: Overview } | null,
	/** The same moments now. */
	now: { before: Overview | null; after: Overview },
): Reaction {
	const expected = old && changedTiles(old.before, old.after);
	const changed = now.before && changedTiles(now.before, now.after);
	// Another step came before, or the window got another size: anything can be new.
	if (!old || !expected || !changed) return "different";
	if (expected.length < FEW) return "as before";
	const same = sameTiles(expected, old.after, now.after);
	if (same !== null && same >= 0.75) return "as before";
	if (changed.length >= expected.length / 3) return "different";
	return changed.length >= FEW || expected.length < MANY ? "some" : "none";
}
