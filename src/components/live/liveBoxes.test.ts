import { describe, expect, it } from "vitest";
import { blurAreas } from "@/components/video-editor/annotations/blurredAreas";
import { activeMasks } from "@/components/video-editor/annotations/scene";
import { areaAround, areaBetween, areaIn, type LiveBox } from "./liveBoxes";

const box = (area: Partial<LiveBox> = {}): LiveBox => ({
	id: "a",
	x: 0.1,
	y: 0.2,
	width: 0.2,
	height: 0.1,
	drawnIn: { width: 1000, height: 500 },
	...area,
});

describe("areaBetween", () => {
	it("takes any two corners, and stays inside", () => {
		const area = areaBetween({ x: 0.5, y: 1.4 }, { x: -0.2, y: 0.5 });
		expect(area).toEqual({ x: 0, y: 0.5, width: 0.5, height: 0.5 });
	});

	it("is nothing for a click", () => {
		expect(areaBetween({ x: 0.5, y: 0.5 }, { x: 0.501, y: 0.502 })).toBeNull();
		expect(areaBetween({ x: 0.5, y: 0.5 }, { x: 0.9, y: 0.5 })).toBeNull();
	});
});

describe("areaIn", () => {
	it("is what was drawn while the window keeps its size, also when it comes back to it", () => {
		const { x, y, width, height } = areaIn(box(), { width: 1000, height: 500 });
		expect([x, y, width, height].map((value) => value.toFixed(6))).toEqual([
			"0.100000",
			"0.200000",
			"0.200000",
			"0.100000",
		]);
	});

	it("covers what it covered, wherever the app put that", () => {
		// Pixels from 100 to 300 of 1000, and from 100 to 150 of 500.
		for (const size of [
			{ width: 1500, height: 500 },
			{ width: 600, height: 300 },
			{ width: 320, height: 1200 },
		]) {
			const area = areaIn(box(), size);
			const right = area.x + area.width;
			const bottom = area.y + area.height;
			for (const [from, to, before, now, start, end] of [
				[100, 300, 1000, size.width, area.x, right],
				[100, 150, 500, size.height, area.y, bottom],
			]) {
				for (const place of [from, to]) {
					const fromLeft = place / now;
					const fromRight = (now - (before - place)) / now;
					const stretched = place / before;
					for (const possible of [fromLeft, fromRight, stretched]) {
						if (possible < 0 || possible > 1) continue;
						expect(possible).toBeGreaterThanOrEqual(start - 1e-9);
						expect(possible).toBeLessThanOrEqual(end + 1e-9);
					}
				}
			}
			expect(Math.min(area.x, area.y)).toBeGreaterThanOrEqual(0);
			expect(Math.max(right, bottom)).toBeLessThanOrEqual(1 + 1e-9);
		}
	});
});

describe("areaAround", () => {
	it("covers both", () => {
		const { x, y, width, height } = areaAround(
			{ x: 0.1, y: 0.2, width: 0.2, height: 0.1 },
			{ x: 0.2, y: 0.1, width: 0.3, height: 0.1 },
		);
		expect([x, y]).toEqual([0.1, 0.1]);
		expect(width).toBeCloseTo(0.4);
		expect(height).toBeCloseTo(0.2);
	});
});

describe("blurAreas", () => {
	it("blurs for as long as it lasts", () => {
		const area = areaIn(box(), { width: 1000, height: 500 });
		const regions = blurAreas([area], Number.MAX_SAFE_INTEGER);
		for (const timeMs of [0, 60_000, 8 * 3_600_000])
			expect(activeMasks(regions, timeMs)).toHaveLength(1);
		expect(regions[0].position.x).toBeCloseTo(10);
		expect(regions[0].size.height).toBeCloseTo(10);
	});
});
