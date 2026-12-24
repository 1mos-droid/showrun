import type { Rect } from "./findControl";

// A guide is narrower than a screen. On a picture of a whole desktop nobody
// could read the button that a step is about, so the guide shows its part.

/** Words this high can be read in a guide, in pixels of its picture. */
const READABLE = 24;
/** Any closer, and nobody knows where in the app that is. */
export const CLOSEST = 2;
/** For less than this, the whole picture is better. */
const WORTH_IT = 1.4;
/** What a step is about needs some space around it. */
const FILLS_AT_MOST = 0.8;

type Size = { width: number; height: number };

/** How close all pictures of a guide are, by the height of the words that its steps name. */
export function closenessFor(wordHeights: readonly number[]): number {
	const heights = wordHeights.filter((height) => height > 0).sort((a, b) => a - b);
	if (!heights.length) return 1;
	const closeness = READABLE / heights[Math.floor(heights.length / 2)];
	return closeness < WORTH_IT ? 1 : Math.min(CLOSEST, closeness);
}

/** The part of a picture that shows a place, or all of it. */
export function partAround(place: Rect | null, picture: Size, closeness: number): Rect {
	const width = picture.width / closeness;
	const height = picture.height / closeness;
	if (!place || place.width > width * FILLS_AT_MOST || place.height > height * FILLS_AT_MOST)
		return { x: 0, y: 0, width: picture.width, height: picture.height };
	const within = (middle: number, size: number, whole: number) =>
		Math.min(whole - size, Math.max(0, middle - size / 2));
	return {
		x: within(place.x + place.width / 2, width, picture.width),
		y: within(place.y + place.height / 2, height, picture.height),
		width,
		height,
	};
}
