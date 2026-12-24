import type { AgentStep, PlannedStep } from "../../../shared/agentSteps";
import type { ClipRegion } from "../types";
import { neededTime, type Take } from "./mapTake";
import { eventOf } from "./matchSteps";
import { lengthOf, type Span } from "./spans";

// How fast the next take goes. The edited video may stay on something longer,
// for a caption or a voice. The new take needs that time too, because nothing
// can be shown that wasn't recorded. All other waiting is kept short.

/** Without an edit that asks for more, a pause is at most this long. */
export const LONGEST_PAUSE_MS = 1500;
/** Between two steps that weren't next to each other before. */
const PAUSE_MS = 700;

export type Pace = {
	/** The least time between what the step before did and what this one does, by its id. */
	before: ReadonlyMap<string, number>;
	/** How long to go on recording after the last step. */
	tailMs: number;
};

export function paceOf(
	from: Pick<Take, "steps" | "durationMs">,
	plan: readonly PlannedStep[],
	/** The clips of the edited video, if there is one. */
	clips?: readonly ClipRegion[],
): Pace {
	const long = (span: Span) =>
		Math.max(
			0,
			Math.round(
				clips ? neededTime(span, clips) : Math.min(lengthOf(span), LONGEST_PAUSE_MS),
			),
		);
	const events = from.steps.flatMap((step: AgentStep) => {
		const event = eventOf(step);
		return event ? [{ id: step.id, event }] : [];
	});
	const places = new Map(events.map(({ id }, index) => [id, index]));
	const before = new Map<string, number>();
	let last: number | undefined = -1;
	for (const step of plan) {
		if (step.action === "chapter") continue;
		const place = places.get(step.id);
		const isNext = place !== undefined && place - 1 === last;
		before.set(
			step.id,
			isNext
				? long({
						startMs: events[place - 1]?.event.endMs ?? 0,
						endMs: events[place].event.startMs,
					})
				: PAUSE_MS,
		);
		last = place;
	}
	return {
		before,
		tailMs:
			last !== undefined && last === events.length - 1 && last >= 0
				? long({ startMs: events[last].event.endMs, endMs: from.durationMs })
				: LONGEST_PAUSE_MS,
	};
}
