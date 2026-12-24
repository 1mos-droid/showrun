import { describe, expect, it } from "vitest";
import { areaAround, findControl, type Pixels, type Rect } from "./findControl";

type Color = readonly [number, number, number];
const SIZE = { width: 600, height: 300 };
const PAGE: Color = [21, 25, 28];
const WORDS: Rect = { x: 250, y: 140, width: 100, height: 20 };

/** A picture with rectangles on it, drawn one after the other. */
function draw(...shapes: { at: Rect; color: Color; radius?: number }[]): Pixels {
	const { width, height } = SIZE;
	const data = new Uint8ClampedArray(4 * width * height);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			let color = PAGE;
			for (const { at, color: own, radius = 0 } of shapes) {
				const dx = Math.max(at.x + radius - x, x - (at.x + at.width - 1 - radius), 0);
				const dy = Math.max(at.y + radius - y, y - (at.y + at.height - 1 - radius), 0);
				if (radius ? Math.hypot(dx, dy) <= radius : dx === 0 && dy === 0) color = own;
			}
			// A video never is quite even.
			const noise = ((x * 7 + y * 13) % 5) - 2;
			data.set(
				[color[0] + noise, color[1] + noise, color[2] - noise, 255],
				4 * (y * width + x),
			);
		}
	return { data, width, height };
}
/** Something like letters: bars of different heights with gaps between them. */
const letters = ({ x, y, width, height }: Rect, color: Color) =>
	Array.from({ length: Math.floor(width / 10) }, (_, index) => ({
		at: {
			x: x + index * 10,
			y: y + (index % 3) * 3,
			width: 6,
			height: height - (index % 3) * 3,
		},
		color,
	}));

const around = (margin: { x: number; y: number }): Rect => ({
	x: WORDS.x - margin.x,
	y: WORDS.y - margin.y,
	width: WORDS.width + 2 * margin.x,
	height: WORDS.height + 2 * margin.y,
});
/** Two places that differ by no more than a few pixels. */
function expectPlace(found: Rect | null, expected: Rect, tolerance = 3) {
	expect(found).not.toBeNull();
	if (!found) return;
	for (const [is, should] of [
		[found.x, expected.x],
		[found.y, expected.y],
		[found.x + found.width, expected.x + expected.width],
		[found.y + found.height, expected.y + expected.height],
	])
		expect(Math.abs(is - should)).toBeLessThanOrEqual(tolerance);
}

const WHITE: Color = [240, 240, 240];
const GREEN: Color = [100, 210, 170];

describe("the button around some words", () => {
	it("is found by its color, also with round corners", () => {
		const at = around({ x: 28, y: 18 });
		expectPlace(findControl(draw({ at, color: GREEN }, ...letters(WORDS, PAGE)), WORDS), at);
		const pill = draw({ at, color: GREEN, radius: 28 }, ...letters(WORDS, PAGE));
		expectPlace(findControl(pill, WORDS), at, 8);
	});

	it("is found by a thin line around it", () => {
		const at = around({ x: 20, y: 16 });
		const inside = { x: at.x + 2, y: at.y + 2, width: at.width - 4, height: at.height - 4 };
		const button = draw(
			{ at, color: [42, 47, 54] },
			{ at: inside, color: PAGE },
			...letters(WORDS, WHITE),
		);
		expectPlace(findControl(button, WORDS), at);
	});

	it("is found when the letters stand out a little", () => {
		const at = around({ x: 28, y: 18 });
		const taller = { ...WORDS, y: WORDS.y - 2, height: WORDS.height + 4 };
		const button = draw({ at, color: GREEN }, ...letters(taller, PAGE));
		expectPlace(findControl(button, WORDS), at);
	});

	it("can be a long field, with an icon in it and the pointer on it", () => {
		const at = { x: 240, y: 126, width: 300, height: 48 };
		const field = draw(
			{ at, color: [60, 66, 74] },
			...letters(WORDS, WHITE),
			{ at: { x: 500, y: 142, width: 16, height: 16 }, color: WHITE },
			{ at: { x: 290, y: 150, width: 14, height: 40 }, color: [0, 0, 0] },
		);
		const words = { ...WORDS, width: 60 };
		expectPlace(findControl(field, words), at);
	});

	it("isn't made up for words that stand alone", () => {
		expect(findControl(draw(...letters(WORDS, WHITE)), WORDS)).toBeNull();
		const list = draw(
			...letters({ ...WORDS, y: 100 }, WHITE),
			...letters(WORDS, WHITE),
			...letters({ ...WORDS, y: 180 }, WHITE),
		);
		expect(findControl(list, WORDS)).toBeNull();
	});

	it("isn't the whole row of a table", () => {
		const line = (y: number) => ({ at: { x: 0, y, width: 600, height: 1 }, color: WHITE });
		expect(findControl(draw(line(125), line(175), ...letters(WORDS, WHITE)), WORDS)).toBeNull();
	});
});

it("reads only what can matter", () => {
	expect(areaAround({ x: 10, y: 20, width: 50, height: 10 }, SIZE)).toEqual({
		x: 0,
		y: 0,
		width: 184,
		height: 54,
	});
});
