import { describe, expect, it } from "vitest";
import { closenessFor, partAround } from "./closeUp";

describe("how close a guide's pictures are", () => {
	it("shows a small window as a whole", () => {
		expect(closenessFor([19, 18, 20])).toBe(1);
		expect(closenessFor([])).toBe(1);
		expect(closenessFor([0, 0])).toBe(1);
	});

	it("goes closer to the small words of a large screen", () => {
		expect(closenessFor([15])).toBeCloseTo(1.6);
		expect(closenessFor([6])).toBe(2);
	});

	it("is the same for all steps, whatever a heading's size is", () => {
		expect(closenessFor([15, 60, 14])).toBeCloseTo(1.6);
	});
});

describe("the part of a picture", () => {
	const picture = { width: 1600, height: 1000 };

	it("has the place in its middle", () => {
		const place = { x: 700, y: 480, width: 100, height: 20 };
		expect(partAround(place, picture, 2)).toEqual({ x: 350, y: 240, width: 800, height: 500 });
	});

	it("stays inside of the picture", () => {
		const corner = { x: 1550, y: 5, width: 40, height: 20 };
		expect(partAround(corner, picture, 2)).toEqual({ x: 800, y: 0, width: 800, height: 500 });
	});

	it("is all of it when the place is large or missing", () => {
		const whole = { x: 0, y: 0, ...picture };
		const wide = { x: 100, y: 480, width: 700, height: 20 };
		expect(partAround(wide, picture, 2)).toEqual(whole);
		expect(partAround(null, picture, 2)).toEqual(whole);
		expect(partAround({ x: 700, y: 480, width: 10, height: 10 }, picture, 1)).toEqual(whole);
	});
});
