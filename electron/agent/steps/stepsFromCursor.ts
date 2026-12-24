import type { AgentStep } from "../../../src/shared/agentSteps";
import type { CursorTelemetryPoint } from "../../ipc/types";

// Steps for a take someone recorded by hand, from the clicks that are saved
// with its pointer. What they typed or scrolled is not saved, so they add
// that themselves before the take is shot again.

/** A step starts when the pointer sets off, but no earlier than this before the click. */
const MAX_APPROACH_MS = 1200;
/** A pointer that stays put this long was not on its way yet. */
const REST_MS = 120;
/** Less than this between two samples is standing still. Fractions of the picture. */
const STILL = 0.001;
/** A press that moves further than this is a drag, not a click by a shaky hand. */
const DRAG_DISTANCE = 0.01;
/** Clicks on one spot this soon after each other are a double click. */
const DOUBLE_CLICK_MS = 500;

const BUTTONS = { 1: "left", 2: "right", 3: "middle" } as const;

type Press = {
	button: keyof typeof BUTTONS;
	from: CursorTelemetryPoint;
	to?: CursorTelemetryPoint;
};

const distance = (a: CursorTelemetryPoint, b: CursorTelemetryPoint) =>
	Math.hypot(a.cx - b.cx, a.cy - b.cy);

/** Every press of a mouse button, with where it was let go. Samples are in order of time. */
function pressesIn(samples: readonly CursorTelemetryPoint[]): Press[] {
	const presses: Press[] = [];
	for (const sample of samples) {
		switch (sample.interactionType) {
			case "click":
			case "double-click":
				presses.push({ button: sample.mouseButton ?? 1, from: sample });
				break;
			case "right-click":
				presses.push({ button: 2, from: sample });
				break;
			case "middle-click":
				presses.push({ button: 3, from: sample });
				break;
			case "mouseup": {
				const press = [...presses]
					.reverse()
					.find(
						({ button, to }) =>
							!to && (!sample.mouseButton || button === sample.mouseButton),
					);
				if (press) press.to = sample;
				break;
			}
		}
	}
	return presses;
}

/** The pointer is saved on its own clock, which can run a little behind the steps. */
const CLOCK_SLACK_MS = 100;

/** Tells clicks and drags when the button went down, where the recording knows. */
export function addPressTimes(
	steps: readonly AgentStep[],
	samples: readonly CursorTelemetryPoint[],
): AgentStep[] {
	const presses = pressesIn(samples).map(({ from }) => from.timeMs);
	return steps.map((step) => {
		if ((step.action !== "click" && step.action !== "drag") || step.pressMs !== undefined)
			return step;
		const press = presses.find((ms) => ms >= step.startMs && ms <= step.endMs + CLOCK_SLACK_MS);
		return press === undefined
			? step
			: { ...step, pressMs: Math.round(Math.min(press, step.endMs)) };
	});
}

/** When the pointer set off for a press, looking back from it. */
function setOff(
	moves: readonly CursorTelemetryPoint[],
	press: CursorTelemetryPoint,
	after: number,
) {
	const earliest = Math.max(after, press.timeMs - MAX_APPROACH_MS);
	let start = press.timeMs;
	let next = press;
	let moved = false;
	let rested = 0;
	for (let i = moves.length - 1; i >= 0; i--) {
		const sample = moves[i];
		if (sample.timeMs > press.timeMs) continue;
		if (sample.timeMs < earliest) break;
		if (distance(sample, next) > STILL) {
			moved = true;
			rested = 0;
			start = sample.timeMs;
		} else {
			// It may wait on the button before the click, but not before it left.
			rested += next.timeMs - sample.timeMs;
			if (moved && rested >= REST_MS) break;
		}
		next = sample;
	}
	return moved ? start : Math.max(after, press.timeMs - REST_MS);
}

/**
 * Gives steps their place from the recorded pointer. Some desktops don't tell
 * which part of the screen is being recorded, but the pointer is saved as it
 * moved in the video, and when a step ends it is still where that step was.
 */
export function placeSteps(
	steps: readonly AgentStep[],
	unplaced: ReadonlySet<string>,
	samples: readonly CursorTelemetryPoint[],
): AgentStep[] {
	const pointer = samples.filter(({ interactionType }) => interactionType !== "manual-zoom");
	const presses = pressesIn(samples);
	const placeAt = (ms: number) => {
		const last = [...pointer].reverse().find(({ timeMs }) => timeMs <= ms);
		// Hidden means that it was outside what is recorded.
		return last && last.cursorVisible !== false ? { cx: last.cx, cy: last.cy } : undefined;
	};
	return steps.map((step) => {
		if (!unplaced.has(step.id)) return step;
		const end = placeAt(step.endMs);
		if (step.action !== "drag") return end ? { ...step, at: end } : step;
		const press = presses.find(
			({ from }) => from.timeMs >= step.startMs && from.timeMs <= step.endMs,
		);
		return press && end
			? { ...step, at: { cx: press.from.cx, cy: press.from.cy }, to: end }
			: step;
	});
}

/** The clicks and drags of a take. Their ids come out the same every time. */
export function stepsFromCursor(samples: readonly CursorTelemetryPoint[]): AgentStep[] {
	const moves = samples.filter(({ interactionType }) => (interactionType ?? "move") === "move");
	const steps: AgentStep[] = [];
	let last: Press | undefined;
	for (const press of pressesIn(samples)) {
		const { button, from, to = from } = press;
		const previous = steps[steps.length - 1];
		const dragged = button === 1 && distance(from, to) > DRAG_DISTANCE;
		if (
			!dragged &&
			last?.button === button &&
			previous?.action === "click" &&
			from.timeMs - last.from.timeMs <= DOUBLE_CLICK_MS &&
			distance(last.from, from) <= DRAG_DISTANCE
		) {
			previous.count = Math.min(3, (previous.count ?? 1) + 1);
			previous.endMs = Math.round(to.timeMs);
		} else {
			steps.push({
				id: `${steps.length + 1}-${Math.round(from.timeMs)}`,
				action: dragged ? "drag" : "click",
				startMs: Math.round(setOff(moves, from, previous?.endMs ?? 0)),
				endMs: Math.round(to.timeMs),
				pressMs: Math.round(from.timeMs),
				at: { cx: from.cx, cy: from.cy },
				...(dragged
					? { to: { cx: to.cx, cy: to.cy } }
					: { button: BUTTONS[button], count: 1 }),
			});
		}
		last = press;
	}
	return steps;
}
