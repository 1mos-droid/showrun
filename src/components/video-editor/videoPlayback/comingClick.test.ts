import { describe, expect, it } from "vitest";
import type { ClipRegion, CursorTelemetryPoint } from "../types";
import { comingClick } from "./comingClick";

const click = (timeMs: number, cx: number, more: Partial<CursorTelemetryPoint> = {}) => [
	{ timeMs, cx, cy: 0.5, interactionType: "click" as const, ...more },
	{ timeMs: timeMs + 60, cx, cy: 0.5, interactionType: "mouseup" as const },
];
const clip = (id: string, startMs: number, endMs: number, sourceStartMs: number, speed = 1) =>
	({ id, startMs, endMs, sourceStartMs, speed }) as ClipRegion;
const END = Number.POSITIVE_INFINITY;

describe("comingClick", () => {
	const samples = [...click(2000, 0.1), ...click(5000, 0.9)];

	it("says where the next click is, shortly before it", () => {
		expect(comingClick(samples, undefined, 1200, END)).toBeNull();
		expect(comingClick(samples, undefined, 1300, END)?.cx).toBe(0.1);
		expect(comingClick(samples, undefined, 1999, END)?.cx).toBe(0.1);
		expect(comingClick(samples, undefined, 2000, END)).toBeNull();
		expect(comingClick(samples, undefined, 4400, END)?.cx).toBe(0.9);
		expect(comingClick(samples, undefined, 6000, END)).toBeNull();
	});

	it("ignores a click after the zoom", () => {
		expect(comingClick(samples, undefined, 1500, 1900)).toBeNull();
		expect(comingClick(samples, undefined, 1500, 2100)?.cx).toBe(0.1);
	});

	it("sees past a cut", () => {
		// Between 2500 and 4700, the recording shows nothing.
		const clips = [clip("b", 2500, 4000, 4700), clip("a", 0, 2500, 0)];
		expect(comingClick(samples, clips, 2000, END)).toBeNull();
		expect(comingClick(samples, clips, 2150, END)?.cx).toBe(0.9);
		expect(comingClick(samples, clips, 2799, END)?.cx).toBe(0.9);
		expect(comingClick(samples, clips, 2800, END)).toBeNull();
	});

	it("doesn't look for a click that was cut out", () => {
		const clips = [clip("a", 0, 1900, 0), clip("b", 1900, 3000, 2400)];
		expect(comingClick(samples, clips, 1500, END)).toBeNull();
		expect(comingClick(samples, clips, 1899, END)).toBeNull();
	});

	it("counts the time that the video takes, not the recording", () => {
		const fast = [clip("a", 0, 3000, 0, 2)];
		expect(comingClick(samples, fast, 299, END)).toBeNull();
		expect(comingClick(samples, fast, 300, END)?.cx).toBe(0.1);
		expect(comingClick(samples, fast, 1000, END)).toBeNull();
	});

	it("stays with a drag until it ends", () => {
		const drag: CursorTelemetryPoint[] = [
			{ timeMs: 1000, cx: 0.1, cy: 0.5, interactionType: "click", mouseButton: 1 },
			{ timeMs: 2500, cx: 0.8, cy: 0.5, interactionType: "mouseup", mouseButton: 1 },
			...click(2900, 0.2),
		];
		expect(comingClick(drag, undefined, 2400, END)).toBeNull();
		expect(comingClick(drag, undefined, 2500, END)?.cx).toBe(0.2);
	});

	it("leaves out clicks that nobody sees", () => {
		const hidden = [
			{ timeMs: 0, cx: 0.5, cy: 0.5, cursorVisible: true },
			{ timeMs: 1000, cx: 0.5, cy: 0.5, cursorVisible: false },
			...click(2000, 0.1),
			{ timeMs: 3000, cx: 0.5, cy: 0.5, cursorVisible: true },
			...click(5000, 0.9),
		];
		expect(comingClick(hidden, undefined, 1900, END)).toBeNull();
		expect(comingClick(hidden, undefined, 4900, END)?.cx).toBe(0.9);
	});

	it("notices more cursor data and other clips", () => {
		const growing = [...click(1000, 0.3)];
		expect(comingClick(growing, undefined, 1900, END)).toBeNull();
		growing.push(...click(2000, 0.7));
		expect(comingClick(growing, undefined, 1900, END)?.cx).toBe(0.7);
		expect(comingClick(growing, [clip("a", 0, 1500, 0)], 1400, END)).toBeNull();
	});
});
