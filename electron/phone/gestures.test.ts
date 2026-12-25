import { describe, expect, it } from "vitest";
import { swipeStrokes } from "./gestures";

const phone = { width: 390, height: 844 };

describe("swipeStrokes", () => {
	it("scrolls down with a finger that goes up, through the middle", () => {
		const [stroke] = swipeStrokes(0, 300, phone);
		// Fifteen points more than the page moves, for the part that starts the scroll.
		expect(stroke.from).toEqual({ x: 195, y: 580 });
		expect(stroke.to).toEqual({ x: 195, y: 265 });
		expect(stroke.ms).toBe(420);
	});

	it("splits a long scroll into even strokes of at most part of the screen", () => {
		const strokes = swipeStrokes(0, -1000, phone);
		expect(strokes).toHaveLength(3);
		const moved = strokes.map(({ from, to }) => to.y - from.y);
		expect(moved.every((y) => y > 0 && y <= 844 * 0.55)).toBe(true);
		expect(Math.abs(moved.reduce((sum, y) => sum + y, 0) - 1000 - 3 * 15)).toBeLessThanOrEqual(
			3,
		);
	});

	it("swipes sideways too, and does nothing for no scroll", () => {
		const [stroke] = swipeStrokes(200, 0, phone);
		expect(stroke.from.x - stroke.to.x).toBe(215);
		expect(stroke.from.y).toBe(stroke.to.y);
		expect(swipeStrokes(0, 0, phone)).toEqual([]);
	});

	it("keeps a short swipe slow enough for the page to follow", () => {
		expect(swipeStrokes(0, 40, phone)[0].ms).toBe(250);
	});
});
