import { describe, expect, it, vi } from "vitest";

vi.mock("../export/finishedFrames", () => ({ openFinishedFrames: vi.fn() }));

import { markAround } from "./drawGuide";

const picture = { width: 1600, height: 1000 };

describe("the mark in a guide's picture", () => {
	it("leaves some space around the words on a button", () => {
		expect(markAround({ x: 400, y: 300, width: 100, height: 20 }, picture)).toEqual({
			x: 391,
			y: 291,
			width: 118,
			height: 38,
		});
	});

	it("is a ring around a place without a size", () => {
		expect(markAround({ x: 400, y: 300, width: 0, height: 0 }, picture)).toEqual({
			x: 370,
			y: 270,
			width: 60,
			height: 60,
		});
	});

	it("is as thick on a small picture as on a large one", () => {
		const small = markAround(
			{ x: 200, y: 150, width: 0, height: 0 },
			{ width: 800, height: 500 },
		);
		expect(small).toEqual({ x: 185, y: 135, width: 30, height: 30 });
	});

	it("stays inside of the picture", () => {
		const mark = markAround({ x: -20, y: 990, width: 100, height: 20 }, picture);
		expect(mark).toEqual({ x: 4, y: 981, width: 85, height: 15 });
	});

	it("is missing when a zoom moved the target out of the picture", () => {
		expect(markAround({ x: 1700, y: 300, width: 100, height: 20 }, picture)).toBeNull();
		expect(markAround({ x: 400, y: -80, width: 100, height: 20 }, picture)).toBeNull();
	});
});
