import { setTimeout as sleep } from "node:timers/promises";
import type { PlannedStep } from "../../../src/shared/agentSteps";
import type { ShootAnswer, ShootProblem } from "../../../src/shared/shootAgain";
import type { AgentDesktop } from "../electronDesktop";
import {
	type FindOptions,
	findTarget,
	placeAt,
	type Target,
	targetFrom,
	withName,
} from "./findTarget";
import { findWindow } from "./findWindow";
import { overviewOf, sameScreen } from "./looks";
import { newNameOf } from "./newName";
import type { OldTake } from "./oldTake";
import { PlayStopped } from "./player";
import { isUnchanged, type Seen } from "./screenNow";

// Before anything is recorded: does the app show what the first step needs?
// When its button only has another name or place now, that is said here, so
// that it doesn't have to be asked again in the middle of the video.

export type StartOptions = FindOptions & {
	plan: PlannedStep[];
	/** What the last take showed. */
	old: OldTake;
	/** New names of buttons by their old ones. It adds to them. */
	renamed: Map<string, string>;
	desktop: Pick<AgentDesktop, "windows">;
	/** The part of the screen that will be recorded. */
	look(): Promise<Seen>;
	ask(problem: ShootProblem & { step: PlannedStep }): Promise<ShootAnswer>;
	/** How long the app has to look right before it asks. */
	patienceMs: number;
	signal: AbortSignal;
};

const POLL_MS = 250;
/** A screen that looks this much as it did is the same page of the app. */
const ALIKE = 0.5;

/** The first step that needs something from the app. */
export const firstStep = (plan: readonly PlannedStep[]): PlannedStep | undefined =>
	plan.find(({ action }) => action !== "chapter" && action !== "wait");

/** Waits until the app is where the demo starts. Returns what to play, with what was said about it. */
export async function checkStart(
	options: StartOptions,
): Promise<{ plan: PlannedStep[]; old: OldTake }> {
	const { renamed, desktop, look, ask, patienceMs, signal } = options;
	let { plan, old } = options;
	const change = (step: PlannedStep, target: Target) => {
		const was = old.steps.get(step.id);
		if (!was) return;
		old = { ...old, steps: new Map(old.steps).set(step.id, { ...was, target }) };
		const { label = step.label } = target;
		plan = plan.map((other) => (other === step && label ? { ...step, label } : other));
	};

	for (;;) {
		const step = firstStep(plan);
		if (!step) throw new PlayStopped();
		const was = old.steps.get(step.id);
		const target = was?.target;
		const last: { seen?: Seen } = {};
		const isReady = async () => {
			if (step.action === "focus_window")
				return !step.window || findWindow(await desktop.windows(), step.window) !== null;
			if (!was || !target) return true;
			const now = await look();
			// Reading takes a while, so the same picture isn't read twice.
			if (last.seen && isUnchanged(last.seen.picture, now.picture)) return false;
			last.seen = now;
			const found = await findTarget(target, now, options);
			if (found && (found.how !== "place" || found.label)) return true;
			// An empty place says nothing about the app, and a wrong move does no harm.
			const canGuess = step.action === "move" || step.action === "scroll";
			if (!found && !canGuess) return false;
			const alike = was.screen && sameScreen(was.screen, overviewOf(now.edges));
			return (alike ?? 0) >= ALIKE;
		};
		const deadline = Date.now() + patienceMs;
		let ready = false;
		do {
			signal.throwIfAborted();
			ready = await isReady();
			if (!ready) await sleep(POLL_MS, undefined, { signal });
		} while (!ready && Date.now() < deadline);
		if (ready) return { plan, old };

		const kind = step.action === "focus_window" ? "window" : "start";
		const maybe = last.seen && (await newNameOf(target, old, step.id, last.seen));
		const answer = await ask({ kind, step, ...(maybe ? { maybe } : {}) });
		switch (answer.do) {
			case "same place":
				return { plan, old };
			case "skip":
				plan = plan.filter((other) => other !== step);
				break;
			case "label":
				if (target?.label) renamed.set(target.label, answer.label);
				change(step, withName(target ?? { looks: [] }, answer.label));
				break;
			case "point": {
				const now = await look();
				const { width, height } = now.edges;
				const at = { x: answer.at.cx * width, y: answer.at.cy * height };
				const found = await placeAt(at, now);
				if (target?.label && found.label) renamed.set(target.label, found.label);
				change(step, targetFrom(found, now));
				return { plan, old };
			}
		}
	}
}
