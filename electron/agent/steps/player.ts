import { setTimeout as sleep } from "node:timers/promises";
import type { Pace } from "../../../src/components/video-editor/reshoot/pace";
import type { PlannedStep } from "../../../src/shared/agentSteps";
import type { ShootAnswer, ShootProblem } from "../../../src/shared/shootAgain";
import type { ScreenPoint } from "../../ipc/cursor/linuxWaylandPointer";
import type { AgentDesktop } from "../electronDesktop";
import { GLIDE_FRAME_MS, glidePath } from "../handPace";
import type { TextBox } from "../screenText";
import type { StepDraft, StepRecorder } from "../stepLog";
import {
	type Found,
	findInPlace,
	findTarget,
	placeAt,
	placesOf,
	type Target,
	targetFrom,
	withName,
} from "./findTarget";
import { findWindow } from "./findWindow";
import { changedTiles, type Overview, overviewOf, sameScreen } from "./looks";
import { newNameOf } from "./newName";
import { type OldTake, targetOf } from "./oldTake";
import { type Reaction, reactionOf } from "./readiness";
import { isUnchanged, type Seen } from "./screenNow";

// Performs the steps of a demo again on the real desktop. Before each step it
// waits until the app is ready, finds the button wherever it is now, and keeps
// the pace of the edited video. When it can't be sure what to do, it asks.

export type PlayQuestion = ShootProblem & {
	step: PlannedStep;
	/** Its place in the plan. */
	index: number;
};

/** Thrown when nobody is there to answer a question. */
export class PlayUnanswered extends Error {}

/** Thrown when the answer to a question was to stop. */
export class PlayStopped extends Error {
	constructor() {
		super("Stopped");
	}
}

export type PlayerOptions = {
	plan: readonly PlannedStep[];
	/** What the last take showed. */
	old: OldTake;
	/** How large the last take was, in points. */
	size?: { width: number; height: number };
	/** How long the app was busy before a step in the last take, by the step's id. */
	reactions?: ReadonlyMap<string, number>;
	pace: Pace;
	/** Private text by the step's id. A step without its text is left out. */
	texts?: ReadonlyMap<string, string>;
	/** The app has another language now: other labels in the same places are fine. */
	newLabels?: boolean;
	/** New names of buttons by their old ones. It adds what the answers say. */
	renamed?: Map<string, string>;
	desktop: Pick<
		AgentDesktop,
		| "cursor"
		| "moveTo"
		| "click"
		| "drag"
		| "scroll"
		| "typeText"
		| "pressKeys"
		| "focusWindow"
		| "windows"
	>;
	/** The recorded part of the screen now. */
	look(): Promise<Seen>;
	/** The window that the steps are in. It gets the keyboard back after a question. */
	window?: string;
	steps: StepRecorder;
	/** The recording pauses while a question is open. */
	pause(): Promise<void>;
	resume(): Promise<void>;
	ask(question: PlayQuestion): Promise<ShootAnswer>;
	/** How long it waits for something to appear before it asks. */
	patienceMs?: number;
	/** Someone wrote the labels down, so nothing else will do. */
	isScript?: boolean;
	onStep?(step: PlannedStep, index: number): void;
	/** Every step is done. It only waits for what the last one did. */
	onDone?(): void;
	signal: AbortSignal;
	/** Another clock for tests. */
	clock?: { now(): number; wait(ms: number): Promise<void> };
};

/** How often it looks at the screen while it waits. */
const POLL_MS = 250;
/** How long it waits for something to appear before it asks. */
const PATIENCE_MS = 10_000;
/**
 * After this long without one, the best guess will do for a step that can't do
 * harm. What has a name gets all the time there is.
 */
const GUESS_MS = 3000;
/** A screen that never comes to rest, like one with a film, is waited for this much longer. */
const RESTLESS_MS = 4000;
/** A pointer this far from where it was left was moved by someone else. */
const MOVED = 25;
/** The screen is back to how it was. */
const SAME = 0.97;

type Ready = { seen: Seen; at?: Found };

const distance = (a: ScreenPoint, b: ScreenPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const shift = <T extends ScreenPoint>(thing: T, by: ScreenPoint): T => ({
	...thing,
	x: thing.x + by.x,
	y: thing.y + by.y,
});

/** Whether the app is done with the step before, so that this one can follow. */
function isDone(
	reaction: Reaction,
	/** Where the button is: nowhere for a step that has none. */
	place: "here" | "elsewhere" | "nowhere",
	time: { sinceMs: number; busyMs: number; stillMs: number },
): boolean {
	if (reaction === "as before" && place !== "elsewhere") return true;
	const sinceMs = time.sinceMs - time.busyMs;
	if (sinceMs < 0) return false;
	// A button somewhere else could also be another one with the same name,
	// while the right one is still to come.
	const isStill = time.stillMs >= (place === "elsewhere" ? 1000 : 500);
	if (!isStill && sinceMs < RESTLESS_MS) return false;
	if (reaction === "none") return place !== "nowhere" && sinceMs >= RESTLESS_MS;
	return reaction !== "some" || sinceMs >= 2000;
}

export async function playSteps(options: PlayerOptions): Promise<void> {
	const { plan, old, size, pace, desktop, steps, signal, renamed = new Map() } = options;
	const { patienceMs = PATIENCE_MS } = options;
	const clock = options.clock ?? {
		now: () => performance.now(),
		wait: (ms: number) => sleep(ms, undefined, { signal }),
	};
	/** The steps of the last take. */
	const order = [...old.steps].flatMap(([id, { screen }]) => (screen ? [id] : []));

	/** The last step that did something, and when. */
	let acted: { id: string | null; ms: number } = { id: null, ms: clock.now() };
	/** The screen right before that, and how to do it again. */
	let before: Overview | null = null;
	let redo: (() => Promise<void>) | null = null;
	let window = options.window;
	/** Where it left the pointer. */
	let hand = await desktop.cursor();
	let seen: Seen | null = null;
	let stillSince = clock.now();

	async function look(): Promise<Seen> {
		signal.throwIfAborted();
		const startedMs = clock.now();
		const now = await options.look();
		if (!seen || !isUnchanged(seen.picture, now.picture)) stillSince = startedMs;
		seen = now;
		return now;
	}

	/** Lets someone take their hand off the mouse. */
	async function pointerRests() {
		let at = await desktop.cursor();
		for (let rests = 0, i = 0; rests < 4 && i < 50; i++) {
			await clock.wait(100);
			const now = await desktop.cursor();
			rests = distance(now, at) > 1 ? 0 : rests + 1;
			at = now;
		}
	}

	/**
	 * A click on the question takes the keyboard away from the app, which closes
	 * an open menu. If the screen is back to how it was before the last step,
	 * that step is done again. The recording is still paused.
	 */
	async function restore(asked: Seen | null) {
		const now = overviewOf((await look()).edges);
		const wanted = asked && overviewOf(asked.edges);
		if (!wanted || !before || !redo || !changedTiles(wanted, now)?.length) return;
		if ((sameScreen(before, now) ?? 0) < SAME) return;
		await redo();
		for (let waited = 0; waited < 5000; waited += POLL_MS) {
			await clock.wait(POLL_MS);
			if ((sameScreen(wanted, overviewOf((await look()).edges)) ?? 0) >= SAME) return;
		}
	}

	async function ask(
		step: PlannedStep,
		index: number,
		/** Found out while the recording is paused, when that takes a moment. */
		problem: ShootProblem | (() => Promise<ShootProblem>),
	) {
		const askedMs = clock.now();
		const asked = seen;
		await options.pause();
		const given = typeof problem === "function" ? await problem() : problem;
		const answer = await options.ask({ ...given, step, index });
		signal.throwIfAborted();
		if (answer.do === "stop") throw new PlayStopped();
		await pointerRests();
		if (window) await desktop.focusWindow(window).catch(() => undefined);
		// The video goes on as if nothing had happened.
		if (distance(await desktop.cursor(), hand) > MOVED) await desktop.moveTo(hand);
		if (answer.do !== "skip") await restore(asked);
		await options.resume();
		hand = await desktop.cursor();
		// The question doesn't count as time that the app had.
		acted = { ...acted, ms: acted.ms + clock.now() - askedMs };
		stillSince = clock.now();
		return answer;
	}

	const pathMs = (to: ScreenPoint) => glidePath(hand, to).length * GLIDE_FRAME_MS;

	/** What the last step changed back then, to know what to wait for. Null when it wasn't next. */
	function expected(id: string | null) {
		const place = id === null ? order.length : order.indexOf(id);
		const after = id === null ? old.last : old.steps.get(id)?.screen;
		const last = acted.id === null ? undefined : old.steps.get(acted.id)?.screen;
		return after && last && acted.id === order[place - 1] ? { before: last, after } : null;
	}

	const timeSoFar = (busyMs = 0) => ({
		sinceMs: clock.now() - acted.ms,
		stillMs: clock.now() - stillSince,
		busyMs,
	});

	/** Finds a target by what it was, then by the name that it is known to have now. */
	async function find(target: Target, now: Seen): Promise<Found | null> {
		const found = await findTarget(target, now);
		if (found) return found;
		const name = target.label && renamed.get(target.label);
		const byName = name ? await findTarget(withName(target, name), now) : null;
		return byName ?? (options.newLabels ? findTarget(target, now, options) : null);
	}

	/** The next steps on the same button don't have to ask. */
	function learn({ label }: Target, now?: string) {
		if (label && now) renamed.set(label, now);
	}

	/** Finds what a drag ends on. */
	async function endOf(step: PlannedStep, start: Found, now: Seen) {
		const was = old.steps.get(step.id);
		const target = was?.to ?? (step.to && targetOf({ ...step, at: step.to }, size, false));
		const own = target?.looks.length ? await findTarget(target, now) : null;
		if (own) return own.at;
		// An empty place moves along with where the drag starts.
		const from = was?.target?.at ?? targetOf(step, size).at;
		if (!target?.at || !from) throw new Error("Where the drag ends isn't known");
		return shift(target.at, { x: start.at.x - from.x, y: start.at.y - from.y });
	}

	/** Waits until the app is ready for a step and finds what it is on. Null to leave it out. */
	async function prepare(step: PlannedStep, index: number): Promise<Ready | null> {
		const was = old.steps.get(step.id);
		const isNamed = step.label !== undefined;
		const canGuess =
			(step.action === "move" || step.action === "scroll") && !(isNamed && options.isScript);
		const guessMs = isNamed ? patienceMs : GUESS_MS;
		const isOnPlace = step.at !== undefined || step.label !== undefined;
		let target = isOnPlace ? (was?.target ?? targetOf(step, size)) : null;
		if (!target && step.action === "move") return null;
		if (!target && (step.action === "click" || step.action === "drag")) {
			const answer = await ask(step, index, { kind: "outside" });
			// Someone has done it by hand, or it is pointed out.
			if (answer.do !== "point") return null;
			target = targetOf({ ...step, at: answer.at }, await sizeNow());
		}
		/** Where it was when it wasn't in its place, and in which picture. */
		let search: { found: Found | null; seen: Seen } | null = null;
		let sinceMs = clock.now();
		const again = () => {
			search = null;
			sinceMs = clock.now();
		};

		for (;;) {
			const startedMs = clock.now();
			if (distance(await desktop.cursor(), hand) > MOVED) {
				await ask(step, index, { kind: "mouse" });
				again();
			}
			const now = await look();
			let found = target && findInPlace(target, now);
			let place: "here" | "elsewhere" | "nowhere" = target ? "here" : "nowhere";
			if (target && !found) {
				place = "elsewhere";
				const last: { found: Found | null; seen: Seen } | null = search;
				const isSame = last && isUnchanged(last.seen.picture, now.picture);
				if (last?.found)
					found = isSame
						? last.found
						: findInPlace(targetFrom(last.found, last.seen), now);
				const time = timeSoFar();
				if (!found && !isSame && (time.stillMs >= 300 || time.sinceMs >= GUESS_MS)) {
					search = { found: await find(target, now), seen: now };
					// Reading takes a while, and the screen may have changed.
					if (search.found) continue;
				}
				if (!found && canGuess && clock.now() - sinceMs >= guessMs && target.at) {
					const [at] = placesOf(target.at, target.size ?? now.edges, now.edges);
					found = at ? { at, how: "place" } : null;
				}
				if (found?.how === "place") place = "here";
			}
			const reaction = reactionOf(expected(step.id), {
				before,
				after: overviewOf(now.edges),
			});
			const time = timeSoFar(options.reactions?.get(step.id));
			if ((found || !target) && isDone(reaction, place, time)) {
				const at = found && shift(found.at, now.area);
				const isGlide = at && (step.action === "click" || step.action === "drag");
				const early =
					(pace.before.get(step.id) ?? 0) - time.sinceMs - (isGlide ? pathMs(at) : 0);
				if (early <= POLL_MS) {
					await clock.wait(Math.max(0, early));
					return { seen: now, ...(found ? { at: found } : {}) };
				}
			} else if (clock.now() - sinceMs >= patienceMs) {
				const missing = async (): Promise<ShootProblem> => {
					const maybe = await newNameOf(target ?? undefined, old, step.id, now);
					return { kind: "missing", ...(maybe ? { maybe } : {}) };
				};
				const answer = await ask(
					step,
					index,
					target ? missing : { kind: "nothing happened" },
				);
				again();
				if (answer.do === "skip") return null;
				if (answer.do === "same place") {
					if (!target?.at) return { seen: await look() };
					const [at] = placesOf(target.at, target.size ?? now.edges, now.edges);
					return onPoint(at, target);
				}
				if (answer.do === "point") {
					const { width, height } = now.edges;
					const at = { x: answer.at.cx * width, y: answer.at.cy * height };
					return onPoint(at, target);
				}
				if (answer.do === "label" && target) {
					learn(target, answer.label);
					target = withName(target, answer.label);
				}
			}
			await clock.wait(Math.max(20, POLL_MS - (clock.now() - startedMs)));
		}
	}

	const sizeNow = async () => {
		const { width, height } = (await look()).edges;
		return { width, height };
	};

	/** Takes a place that someone chose for a target. */
	async function onPoint(
		at: ScreenPoint | undefined,
		target: Target | null,
	): Promise<Ready | null> {
		if (!at) return null;
		const now = await look();
		const found = await placeAt(at, now);
		if (target) learn(target, found.label);
		return { seen: now, at: found };
	}

	/** Does a step. The time that it took to find its button isn't part of it. */
	async function perform(
		step: PlannedStep,
		{ seen: now, at: found }: Ready,
		draft: StepDraft,
		acting: () => void,
	) {
		const onDesktop = <T extends ScreenPoint>(thing: T) => shift(thing, now.area);
		const at = found && onDesktop(found.at);
		draft.id = step.id;
		if (found && at) {
			draft.at = at;
			if (found.label) draft.label = found.label;
			if (found.box) draft.box = onDesktop<TextBox>(found.box);
			if (found.near) {
				const { text, ...box } = onDesktop(found.near);
				draft.near = { text, box };
			}
		}
		const screen = overviewOf(now.edges);
		let again: (() => Promise<void>) | null = null;
		let actedMs: number | undefined;
		switch (step.action) {
			case "move":
				acting();
				if (at) await desktop.moveTo(at);
				break;
			case "click": {
				const { button = "left", count = 1 } = step;
				Object.assign(draft, { button, count });
				acting();
				if (at) await desktop.moveTo(at);
				actedMs = clock.now();
				await desktop.click(button, count);
				again = async () => {
					if (at) await desktop.moveTo(at);
					await desktop.click(button, count);
				};
				break;
			}
			case "drag":
				if (!found || !at) break;
				draft.to = onDesktop(await endOf(step, found, now));
				acting();
				await desktop.drag(at, draft.to);
				break;
			case "scroll": {
				const { dx = 0, dy = 0 } = step;
				Object.assign(draft, { dx, dy });
				acting();
				if (at) await desktop.moveTo(at);
				await desktop.scroll(dx, dy);
				break;
			}
			case "type": {
				const text = textOf(step);
				Object.assign(draft, { text, ...(step.secret ? { secret: true } : {}) });
				acting();
				await desktop.typeText(text);
				break;
			}
			case "keys": {
				const { keys = "" } = step;
				draft.keys = keys;
				acting();
				await desktop.pressKeys(keys);
				again = () => desktop.pressKeys(keys);
				break;
			}
			case "wait":
				acting();
				await clock.wait(step.durationMs ?? 500);
				break;
		}
		acted = { id: step.id, ms: actedMs ?? clock.now() };
		before = screen;
		redo = again;
		hand = await desktop.cursor();
	}

	/** Brings a window to the front. */
	async function focus(step: PlannedStep, index: number, draft: StepDraft, acting: () => void) {
		const wanted = step.window;
		for (;;) {
			const found = wanted && findWindow(await desktop.windows(), wanted);
			if (found) {
				const { title, appClass } = found;
				draft.id = step.id;
				draft.window = { title, ...(appClass ? { app: appClass } : {}) };
				const screen = overviewOf((await look()).edges);
				acting();
				await desktop.focusWindow(found.address);
				window = found.address;
				acted = { id: step.id, ms: clock.now() };
				before = screen;
				redo = null;
				return;
			}
			const answer = await ask(step, index, { kind: "window" });
			if (answer.do !== "again") throw new Skipped();
		}
	}

	const textOf = ({ id, text }: PlannedStep) => options.texts?.get(id) ?? text ?? "";

	async function keepPace({ id }: PlannedStep): Promise<Ready> {
		await clock.wait(Math.max(0, acted.ms + (pace.before.get(id) ?? 0) - clock.now()));
		return { seen: await look() };
	}

	async function play(step: PlannedStep, index: number) {
		const { action, note } = step;
		// Web pages are played by the browser that they were recorded in.
		if (action === "select" || action === "navigate") return;
		if (action === "type" && !textOf(step)) return;
		for (;;) {
			try {
				const ready =
					action === "wait" || action === "focus_window"
						? await keepPace(step)
						: await prepare(step, index);
				if (!ready) return;
				return await steps.record(action, note, (draft, acting) =>
					action === "focus_window"
						? focus(step, index, draft, acting)
						: perform(step, ready, draft, acting),
				);
			} catch (error) {
				if (error instanceof Skipped) return;
				if (
					signal.aborted ||
					error instanceof PlayStopped ||
					error instanceof PlayUnanswered
				)
					throw error;
				const message = error instanceof Error ? error.message : String(error);
				const answer = await ask(step, index, { kind: "failed", message });
				if (answer.do === "skip") return;
			}
		}
	}

	let isStarted = false;
	for (const [index, step] of plan.entries()) {
		signal.throwIfAborted();
		options.onStep?.(step, index);
		if (step.action === "chapter") {
			steps.chapter(step.note ?? "", step.id);
			continue;
		}
		if (!isStarted) {
			isStarted = true;
			await pointerRests();
			hand = await desktop.cursor();
		}
		await play(step, index);
	}

	options.onDone?.();
	// What the last step did belongs to the video too.
	for (let done = false; !done && clock.now() - acted.ms < PATIENCE_MS; ) {
		const reaction = reactionOf(expected(null), {
			before,
			after: overviewOf((await look()).edges),
		});
		done = isDone(reaction, "nowhere", timeSoFar());
		if (!done) await clock.wait(POLL_MS);
	}
	await clock.wait(Math.max(0, acted.ms + pace.tailMs - clock.now()));
}

/** Thrown to leave a step out of the log. */
class Skipped extends Error {}
