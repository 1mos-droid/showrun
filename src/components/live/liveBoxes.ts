import type { BlurredArea } from "@/shared/blurredAreas";

type Size = { width: number; height: number };
type Place = { x: number; y: number };

/** A part of what is shared. */
export type LiveArea = BlurredArea;

/** A part that nobody may read. */
export type LiveBox = LiveArea & {
	id: string;
	/** How large the shared window was when the box was drawn. */
	drawnIn: Size;
};

/** Too small to be drawn on purpose: that was a click. */
const SMALLEST = 0.008;

const within = (value: number) => Math.min(1, Math.max(0, value));

/** The area between two corners, or null when it is hardly one. */
export function areaBetween(from: Place, to: Place): LiveArea | null {
	const [left, right] = [within(Math.min(from.x, to.x)), within(Math.max(from.x, to.x))];
	const [top, bottom] = [within(Math.min(from.y, to.y)), within(Math.max(from.y, to.y))];
	const area = { x: left, y: top, width: right - left, height: bottom - top };
	return Math.max(area.width, area.height) < SMALLEST || !area.width || !area.height
		? null
		: area;
}

/** One side of a box in a window that has another size now, both in pixels. */
function cover(from: number, length: number, before: number, now: number) {
	const moved = now - before;
	const start = Math.max(0, from * before + Math.min(0, moved));
	const end = Math.min(now, (from + length) * before + Math.max(0, moved));
	return [start / now, (end - start) / now];
}

/**
 * What a box covers in a window of this size. An app can leave things where they
 * were from the left or from the right when its window changes, or anywhere in
 * between. The box covers all of that: better too much than too little.
 */
export function areaIn({ x, y, width, height, drawnIn }: LiveBox, size: Size): LiveArea {
	const [left, wide] = cover(x, width, drawnIn.width, size.width);
	const [top, high] = cover(y, height, drawnIn.height, size.height);
	return { x: left, y: top, width: wide, height: high };
}

/** Covers both, when what a box covers has changed. */
export function areaAround(one: LiveArea, other: LiveArea): LiveArea {
	const x = Math.min(one.x, other.x);
	const y = Math.min(one.y, other.y);
	return {
		x,
		y,
		width: Math.max(one.x + one.width, other.x + other.width) - x,
		height: Math.max(one.y + one.height, other.y + other.height) - y,
	};
}
