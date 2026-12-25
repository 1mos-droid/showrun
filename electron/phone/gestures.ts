import type { ScreenPoint } from "../ipc/cursor/linuxWaylandPointer";

// How a finger scrolls a phone's page: it drags the page in strokes of part
// of the screen, then rests before lifting, so the page doesn't fling on and
// stops where it was asked to.

/** How far one stroke moves the page at most, as a part of the screen. */
export const SWIPE_SHARE = 0.55;
/** How far a desktop wheel notch scrolls a page, which a phone's swipe matches. */
export const NOTCH_PX = 100;
/** The finger rests this long before it lifts. */
export const REST_BEFORE_LIFT_MS = 120;
/** And this long between strokes. */
export const BETWEEN_STROKES_MS = 150;
/**
 * How far a finger moves before the page follows it, as Chrome's touch slop.
 * Each stroke goes that much further, so the page moves as far as asked.
 */
export const SLOP_PX = 15;

export type Stroke = { from: ScreenPoint; to: ScreenPoint; ms: number };

/**
 * The strokes that scroll a page by dx and dy pixels, through the middle of
 * the screen. The finger moves the other way from the page's content: to
 * scroll down, it goes up.
 */
export function swipeStrokes(
	dx: number,
	dy: number,
	{ width, height }: { width: number; height: number },
): Stroke[] {
	const count = Math.ceil(
		Math.max(Math.abs(dx) / (width * SWIPE_SHARE), Math.abs(dy) / (height * SWIPE_SHARE)),
	);
	if (!Number.isFinite(count) || count < 1) return [];
	const [x, y] = [dx / count, dy / count];
	const length = Math.hypot(x, y);
	// The finger's way, with the part that only starts the scroll.
	const stretch = (length + SLOP_PX) / length;
	const [fx, fy] = [x * stretch, y * stretch];
	const centre = { x: width / 2, y: height / 2 };
	const inside = (value: number, size: number) =>
		Math.min(size - 1, Math.max(0, Math.round(value)));
	return Array.from({ length: count }, () => ({
		from: { x: inside(centre.x + fx / 2, width), y: inside(centre.y + fy / 2, height) },
		to: { x: inside(centre.x - fx / 2, width), y: inside(centre.y - fy / 2, height) },
		ms: Math.round(Math.max(250, length * 1.4)),
	}));
}
