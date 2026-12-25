import { setTimeout as sleep } from "node:timers/promises";
import { onTheWay, travelMs, whileDragging } from "./agent/handPace";
import { phoneDevice } from "./phone/devices";
import { BETWEEN_STROKES_MS, REST_BEFORE_LIFT_MS, swipeStrokes } from "./phone/gestures";

/** The page's size in CSS points. */
export type Viewport = { width: number; height: number };
export const desktop: Viewport = { width: 1280, height: 720 };
export const width = desktop.width,
	height = desktop.height;
type Point = { x: number; y: number };
type Place = { cx: number; cy: number };
/** What it says, for when nobody knows a selector. */
export type Label = {
	label: string;
	/** Text beside it, which tells it from others that say the same. */
	near?: string;
	/** Where it was. Tells it from others as well. */
	at?: Place;
	/** Showrun read this label in a picture and may be wrong, so without it the place counts. */
	isRead?: boolean;
};
type Target = string | Place | Label;
type Step =
	| { action: "hover" | "click"; target: Target }
	| { action: "drag"; target: Target; to: Target; durationMs: number }
	/** Without a target, it goes to what was clicked last. */
	| { action: "type"; target?: Target; text: string }
	| { action: "select"; target: string; value: string }
	/** In the page's points. Only a finger goes sideways. */
	| { action: "scroll"; deltaY: number; deltaX?: number }
	| { action: "wait"; durationMs: number }
	| { action: "navigate"; path: string };
/** `device` names a phone from `phone/devices`: the page is shown on it and used by touch. */
export type Script = { url: string; steps: Step[]; device?: string };
type Input = {
	type: "mouseMoved" | "mousePressed" | "mouseReleased" | "mouseWheel";
	button: "left" | "none";
	buttons: number;
	clickCount?: number;
	deltaY?: number;
	deltaX?: number;
} & Point;
/** A finger on the screen. An empty list lifts it. */
export type TouchInput = {
	type: "touchStart" | "touchMove" | "touchEnd";
	touchPoints: Point[];
};
export type BrowserDriver = {
	/** By a selector, or by what it says. */
	locate: (target: string | Label) => Promise<Point>;
	dispatch: (input: Input) => Promise<void>;
	/** Only on a phone. */
	touch?: (input: TouchInput) => Promise<void>;
	type: (letter: string) => Promise<void>;
	select: (selector: string, value: string) => Promise<void>;
	navigate: (path: string) => Promise<void>;
};
export class DemoError extends Error {}
/** The farthest one step scrolls a page: the fifty wheel notches an agent may turn at once. */
export const FARTHEST_SCROLL = 5000;
function bounded(n: number, min: number, max: number) {
	return Number.isSafeInteger(n) && n >= min && n <= max;
}
const isText = (t: unknown) => typeof t === "string" && bounded(t.trim().length, 1, 250);
const isPlace = (t: Place) => [t.cx, t.cy].every((v) => Number.isFinite(v) && v >= 0 && v <= 1);
function valid(t: Target) {
	if (typeof t === "string") return isText(t);
	if (t && "label" in t)
		return (
			isText(t.label) && (t.near === undefined || isText(t.near)) && (!t.at || isPlace(t.at))
		);
	return t && isPlace(t);
}
/** Names what a step is on, for messages. */
export const sayTarget = (t: string | Label) => (typeof t === "string" ? t : `“${t.label}”`);
export function validate(script: Script) {
	if (
		!script ||
		typeof script.url !== "string" ||
		script.url.length > 2048 ||
		!Array.isArray(script.steps) ||
		!bounded(script.steps.length, 1, 75)
	)
		throw new DemoError("Invalid demo script.");
	if (script.device !== undefined && !phoneDevice(script.device))
		throw new DemoError("Unknown phone. Use one of Showrun's built-in phones.");
	for (const step of script.steps) {
		if ("target" in step && step.target && !valid(step.target))
			throw new DemoError("Invalid target.");
		switch (step.action) {
			case "click":
			case "hover":
				if (valid(step.target)) continue;
				break;
			case "wait":
				if (bounded(step.durationMs, 50, 15000)) continue;
				break;
			case "drag":
				if (valid(step.target) && valid(step.to) && bounded(step.durationMs, 150, 5000))
					continue;
				break;
			case "select":
				if (
					typeof step.target === "string" &&
					typeof step.value === "string" &&
					step.value.length <= 160
				)
					continue;
				break;
			case "type":
				if (
					typeof step.text === "string" &&
					bounded(step.text.length, 1, 160) &&
					!/[\p{Cc}]/u.test(step.text)
				)
					continue;
				break;
			case "scroll":
				if (
					bounded(step.deltaY, -FARTHEST_SCROLL, FARTHEST_SCROLL) &&
					bounded(step.deltaX ?? 0, -FARTHEST_SCROLL, FARTHEST_SCROLL)
				)
					continue;
				break;
			case "navigate":
				if (
					typeof step.path === "string" &&
					/^\/(?![\\/])/.test(step.path) &&
					step.path.length <= 2048 &&
					new URL(step.path, script.url).origin === new URL(script.url).origin
				)
					continue;
				break;
		}
		throw new DemoError("Unknown or invalid demo action.");
	}
}
export type Sample = {
	timeMs: number;
	cx: number;
	cy: number;
	interactionType: "move" | "click" | "mouseup";
	cursorType: "arrow";
};

// The encoder and input dispatcher share one monotonic clock. Use real dispatch times,
// including layout or navigation waits, so a slow page cannot get ahead of the cursor.
// With `touch`, the page is a phone's: a press is a finger on the glass, a move
// without one only moves the finger above it, and a scroll is a swipe.
export async function play(
	script: Script,
	driver: BrowserDriver,
	clock: () => number,
	signal: AbortSignal,
	{ viewport = desktop, touch = false }: { viewport?: Viewport; touch?: boolean } = {},
) {
	const { width, height } = viewport;
	if (touch && !driver.touch) throw new DemoError("This browser can't take touches.");
	let current = { x: Math.round(width * 0.47), y: Math.round(height * 0.77) };
	const samples: Sample[] = [];
	const actions = [];
	const pause = (ms: number) => sleep(ms, undefined, { signal });
	const point = (t: Target) =>
		typeof t === "string" || "label" in t
			? driver.locate(t)
			: { x: Math.round(t.cx * (width - 1)), y: Math.round(t.cy * (height - 1)) };
	async function mouse(type: Input["type"], p: Point, held = false, deltaY = 0, quiet = false) {
		signal.throwIfAborted();
		const timeMs = clock();
		const press = type === "mousePressed",
			release = type === "mouseReleased";
		if (touch && driver.touch) {
			// A finger only touches the page when it is down.
			if (press) await driver.touch({ type: "touchStart", touchPoints: [p] });
			else if (release) await driver.touch({ type: "touchEnd", touchPoints: [] });
			else if (held) await driver.touch({ type: "touchMove", touchPoints: [p] });
		} else
			await driver.dispatch({
				...p,
				type,
				button: press || release || held ? "left" : "none",
				buttons: press || held ? 1 : 0,
				...(press || release ? { clickCount: 1 } : {}),
				...(type === "mouseWheel" ? { deltaX: 0, deltaY } : {}),
			});
		if (quiet) {
			// A swipe's own press and release aren't clicks, so no zoom follows them.
			samples.push({
				timeMs,
				cx: p.x / width,
				cy: p.y / height,
				interactionType: "move",
				cursorType: "arrow",
			});
			current = p;
			return timeMs;
		}
		samples.push({
			timeMs,
			cx: p.x / width,
			cy: p.y / height,
			interactionType: press ? "click" : release ? "mouseup" : "move",
			cursorType: "arrow",
		});
		current = p;
		return timeMs;
	}
	async function glide(end: Point, dragMs?: number) {
		const start = current;
		const duration = dragMs ?? travelMs(Math.hypot(end.x - start.x, end.y - start.y));
		const began = clock();
		for (;;) {
			const u = Math.min(1, (clock() - began) / duration);
			const { x, y } = (dragMs ? whileDragging : onTheWay)(start, end, u);
			await mouse(
				"mouseMoved",
				{
					x: Math.min(width - 1, Math.max(0, Math.round(x))),
					y: Math.min(height - 1, Math.max(0, Math.round(y))),
				},
				Boolean(dragMs),
			);
			if (u >= 1) break;
			await pause(15);
		}
	}
	/**
	 * Scrolls by dragging the page with a finger, in strokes of at most part of
	 * the screen. The finger rests before it lifts, so the page doesn't fling
	 * on by itself and stops where the step said.
	 */
	async function swipe(deltaX: number, deltaY: number) {
		const strokes = swipeStrokes(deltaX, deltaY, viewport);
		for (const [index, { from, to, ms }] of strokes.entries()) {
			if (index > 0) await pause(BETWEEN_STROKES_MS);
			await glide(from);
			await mouse("mousePressed", from, false, 0, true);
			await glide(to, ms);
			await pause(REST_BEFORE_LIFT_MS);
			await mouse("mouseReleased", to, false, 0, true);
		}
	}
	await mouse("mouseMoved", current);
	// Leave room for Showrun’s zoom ramps without altering press timestamps.
	await pause(950);
	for (const [index, step] of script.steps.entries()) {
		const startMs = clock();
		let pressMs: number | undefined, releaseMs: number | undefined;
		try {
			if (step.action === "wait") await pause(step.durationMs);
			else if (step.action === "navigate") await driver.navigate(step.path);
			else if (step.action === "scroll" && touch) await swipe(step.deltaX ?? 0, step.deltaY);
			else if (step.action === "scroll") {
				let total = 0;
				for (let i = 1; i <= 24; i++) {
					const u = i / 24;
					const next = Math.round(step.deltaY * u * u * (3 - 2 * u));
					await mouse("mouseWheel", current, false, next - total);
					total = next;
					await pause(16);
				}
			} else {
				const { target } = step;
				const canMove = typeof target === "string" || (target && "label" in target);
				if (target) {
					await glide(await point(target));
					await pause(75);
				}
				if (target && canMove) {
					const actual = await point(target);
					if (
						Math.hypot(actual.x - current.x, actual.y - current.y) >
						(step.action === "drag" ? 0 : 3)
					)
						await glide(actual);
				}
				if (step.action === "select") await driver.select(step.target, step.value);
				else if (step.action !== "hover") {
					const to = step.action === "drag" ? await point(step.to) : undefined;
					if (to && target && canMove) {
						const source = await point(target);
						if (source.x !== current.x || source.y !== current.y)
							throw new DemoError(
								"Drag source moved while locating the destination.",
							);
					}
					if (target) {
						pressMs = await mouse("mousePressed", current);
						if (step.action === "drag" && to) await glide(to, step.durationMs);
						else await pause(82);
						releaseMs = await mouse("mouseReleased", current);
					}
					if (step.action === "type") {
						for (const letter of step.text) {
							await pause(65);
							await driver.type(letter);
						}
					}
				}
			}
			actions.push({ action: step.action, startMs, pressMs, releaseMs, endMs: clock() });
			if (step.action !== "wait") await pause(300);
		} catch (error) {
			throw new DemoError(
				`Step ${index + 1} (${step.action}) failed. ${error instanceof DemoError ? error.message : "Check that the target is visible and interactive."}`,
			);
		}
	}
	await pause(1750);
	return { samples, actions };
}
