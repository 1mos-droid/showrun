import type { ScreenPoint } from "../ipc/cursor/linuxWaylandPointer";

// How a hand moves the mouse, turns its wheel and types. A video shows all of
// it, and nobody can follow a pointer that jumps or a text that is just there.

/** A pointer that glides gets a new place this often. */
export const GLIDE_FRAME_MS = 16;
/** It rests on a button before it clicks, so that everyone sees where it is. */
const REST_FRAMES = 5;
const LETTER_MS = 60;
/** Apps lose letters that come any faster. */
const FASTEST_LETTER_MS = 12;
/** Nobody reads along with a long text. */
const LONGEST_TEXT_MS = 4000;
const NOTCH_MS = 45;
const MOST_NOTCHES = 12;

type Area = { x: number; y: number; width: number; height: number };
type Sleep = (ms: number) => Promise<unknown>;

const isIn = ({ x, y }: ScreenPoint, area: Area) =>
	x >= area.x && y >= area.y && x < area.x + area.width && y < area.y + area.height;

/** How long a hand takes for a way. */
export const travelMs = (distance: number) => Math.round(145 + 142 * Math.log2(1 + distance / 140));

/** Where a hand is on its way. It starts and stops softly, and doesn't go quite straight. */
export function onTheWay(from: ScreenPoint, to: ScreenPoint, part: number): ScreenPoint {
	const [dx, dy] = [to.x - from.x, to.y - from.y];
	const done = part ** 3 * (10 - 15 * part + 6 * part * part);
	const bend = Math.min(0.1, 62 / (Math.hypot(dx, dy) || 1)) * (dy > 0 ? -1 : 1);
	const aside = 4 * bend * done * (1 - done);
	return { x: from.x + dx * done - dy * aside, y: from.y + dy * done + dx * aside };
}

/** Where a hand is that drags something. It goes straight there. */
export function whileDragging(from: ScreenPoint, to: ScreenPoint, part: number): ScreenPoint {
	const done = part * part * (3 - 2 * part);
	return { x: from.x + (to.x - from.x) * done, y: from.y + (to.y - from.y) * done };
}

const rounded = ({ x, y }: ScreenPoint) => ({ x: Math.round(x), y: Math.round(y) });

const frames = (durationMs: number, place: (part: number) => ScreenPoint) => {
	const count = Math.max(1, Math.round(durationMs / GLIDE_FRAME_MS));
	return Array.from({ length: count }, (_, index) => rounded(place((index + 1) / count)));
};

/** The way of a pointer, a place for every frame, up to its rest at the end. */
export function glidePath(
	from: ScreenPoint,
	to: ScreenPoint,
	screens: readonly Area[] = [],
): ScreenPoint[] {
	const distance = Math.hypot(to.x - from.x, to.y - from.y);
	if (distance < 2) return [rounded(to)];
	const screen = screens.find((area) => isIn(from, area) && isIn(to, area));
	const way = frames(travelMs(distance), (part) => {
		// Straight on from one screen to another, where a curve could end up beside both.
		if (!screen) return whileDragging(from, to, part);
		const { x, y } = onTheWay(from, to, part);
		return {
			x: Math.min(screen.x + screen.width - 1, Math.max(screen.x, x)),
			y: Math.min(screen.y + screen.height - 1, Math.max(screen.y, y)),
		};
	});
	return [...way, ...Array.from({ length: REST_FRAMES }, () => rounded(to))];
}

/** The way of something that is dragged. Apps need a moment to follow it. */
export function dragPath(from: ScreenPoint, to: ScreenPoint): ScreenPoint[] {
	const distance = Math.hypot(to.x - from.x, to.y - from.y);
	return frames(travelMs(distance) * 1.5, (part) => whileDragging(from, to, part));
}

/** The pause after each letter of a text. */
export function letterMs(text: string): number {
	const { length } = [...text];
	const ms = LONGEST_TEXT_MS / Math.max(1, length);
	return Math.round(Math.min(LETTER_MS, Math.max(FASTEST_LETTER_MS, ms)));
}

/** Types letter after letter where a system could also put in the whole text at once. */
export async function typeLetters(
	text: string,
	type: (letters: string) => Promise<unknown>,
	sleep: Sleep,
) {
	const letters = [...text.replace(/\r\n/g, "\n")];
	const size = Math.ceil((letters.length * LETTER_MS) / LONGEST_TEXT_MS);
	for (let start = 0; start < letters.length; start += size) {
		if (start > 0) await sleep(LETTER_MS);
		await type(letters.slice(start, start + size).join(""));
	}
}

/** Turns a wheel by some notches, one after the other. */
export async function turnWheel(
	dx: number,
	dy: number,
	turn: (dx: number, dy: number) => Promise<unknown>,
	sleep: Sleep,
) {
	const count = Math.min(MOST_NOTCHES, Math.max(Math.abs(dx), Math.abs(dy)));
	let done = { x: 0, y: 0 };
	for (let index = 1; index <= count; index++) {
		const next = rounded(whileDragging({ x: 0, y: 0 }, { x: dx, y: dy }, index / count));
		if (index > 1) await sleep(NOTCH_MS);
		const [x, y] = [next.x - done.x, next.y - done.y];
		if (x || y) await turn(x, y);
		done = next;
	}
}
