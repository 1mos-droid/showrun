import { describe, expect, it } from "vitest";
import type { AgentStep } from "../../../src/shared/agentSteps";
import type { CursorTelemetryPoint } from "../../ipc/types";
import { addPressTimes, placeSteps, stepsFromCursor } from "./stepsFromCursor";

type Kind = CursorTelemetryPoint["interactionType"];

const at = (
	timeMs: number,
	cx: number,
	cy: number,
	interactionType?: Kind,
	extra: Partial<CursorTelemetryPoint> = {},
): CursorTelemetryPoint => ({ timeMs, cx, cy, interactionType, ...extra });

/** The pointer going somewhere in even steps, 25 ms apart. */
function glide(from: [number, number, number], to: [number, number, number]) {
	const [start, x1, y1] = from;
	const [end, x2, y2] = to;
	const samples: CursorTelemetryPoint[] = [];
	for (let ms = start; ms <= end; ms += 25) {
		const part = (ms - start) / (end - start);
		samples.push(at(ms, x1 + (x2 - x1) * part, y1 + (y2 - y1) * part, "move"));
	}
	return samples;
}
const rest = (start: number, end: number, x: number, y: number) =>
	glide([start, x, y], [end, x, y]);

describe("steps from the clicks of a recording", () => {
	const samples = [
		...rest(0, 1000, 0.1, 0.1),
		...glide([1000, 0.1, 0.1], [1400, 0.5, 0.5]),
		at(1450, 0.5, 0.5, "click", { mouseButton: 1 }),
		at(1500, 0.5, 0.5, "mouseup", { mouseButton: 1 }),
		at(1600, 0.501, 0.5, "double-click", { mouseButton: 1 }),
		at(1650, 0.501, 0.5, "mouseup", { mouseButton: 1 }),
		...rest(1675, 3000, 0.501, 0.5),
		at(3000, 0.501, 0.5, "right-click", { mouseButton: 2 }),
		at(3080, 0.501, 0.5, "mouseup", { mouseButton: 2 }),
		...glide([3500, 0.501, 0.5], [4000, 0.2, 0.3]),
		at(4100, 0.2, 0.3, "click", { mouseButton: 1 }),
		...glide([4100, 0.2, 0.3], [4600, 0.7, 0.3]),
		at(4650, 0.7, 0.3, "mouseup", { mouseButton: 1 }),
		// Pressed until the recording ended.
		at(6000, 0.9, 0.9, "middle-click", { mouseButton: 3 }),
	];

	it("finds clicks, double clicks and drags, from when the pointer set off", () => {
		expect(stepsFromCursor(samples)).toEqual([
			{
				id: "1-1450",
				action: "click",
				startMs: 1000,
				endMs: 1650,
				pressMs: 1450,
				at: { cx: 0.5, cy: 0.5 },
				button: "left",
				count: 2,
			},
			{
				id: "2-3000",
				action: "click",
				// The pointer was there already.
				startMs: 2880,
				endMs: 3080,
				pressMs: 3000,
				at: { cx: 0.501, cy: 0.5 },
				button: "right",
				count: 1,
			},
			{
				id: "3-4100",
				action: "drag",
				startMs: 3500,
				endMs: 4650,
				pressMs: 4100,
				at: { cx: 0.2, cy: 0.3 },
				to: { cx: 0.7, cy: 0.3 },
			},
			{
				id: "4-6000",
				action: "click",
				startMs: 5880,
				endMs: 6000,
				pressMs: 6000,
				at: { cx: 0.9, cy: 0.9 },
				button: "middle",
				count: 1,
			},
		]);
	});

	it("tells an agent's steps when they pressed", () => {
		const step = (action: AgentStep["action"], startMs: number, endMs: number) => ({
			id: `${startMs}`,
			action,
			startMs,
			endMs,
		});
		const steps = [
			step("click", 1100, 1400),
			step("type", 1400, 1700),
			step("click", 2000, 2500),
			step("drag", 3400, 4700),
			{ ...step("click", 5900, 6100), pressMs: 5950 },
		];
		expect(addPressTimes(steps, samples).map(({ pressMs }) => pressMs)).toEqual([
			// Its clock ran a little ahead of the pointer's.
			1400,
			undefined,
			undefined,
			4100,
			5950,
		]);
	});

	it("doesn't wait forever for the pointer, nor start before the step before it", () => {
		const slow = [
			...glide([0, 0, 0], [5000, 0.9, 0.9]),
			at(5000, 0.9, 0.9, "click", { mouseButton: 1 }),
			at(5050, 0.9, 0.9, "mouseup"),
			...glide([5050, 0.9, 0.9], [5300, 0.2, 0.2]),
			at(5300, 0.2, 0.2, "click", { mouseButton: 1 }),
			at(5350, 0.2, 0.2, "mouseup"),
		];
		expect(stepsFromCursor(slow).map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
			[3800, 5050],
			[5050, 5350],
		]);
	});

	it("leaves zoom marks and plain movement out", () => {
		expect(
			stepsFromCursor([...glide([0, 0, 0], [900, 1, 1]), at(500, 0.5, 0.5, "manual-zoom")]),
		).toEqual([]);
	});
});

describe("steps whose place isn't known", () => {
	const step = (id: string, action: AgentStep["action"], startMs: number, endMs: number) => ({
		id,
		action,
		startMs,
		endMs,
	});

	it("takes it from the pointer in the video", () => {
		const samples = [
			...glide([0, 0.1, 0.1], [400, 0.5, 0.6]),
			at(450, 0.9, 0.9, "manual-zoom"),
			at(1000, 0.5, 0.6, "click", { mouseButton: 1 }),
			at(1500, 0.8, 0.6, "mouseup", { mouseButton: 1 }),
			at(2000, 0.8, 0.6, "move", { cursorVisible: false }),
		];
		const steps = [
			step("click", "click", 0, 450),
			step("drag", "drag", 900, 1500),
			// It left the recorded window, and this one was placed already.
			step("outside", "click", 1900, 2100),
			{ ...step("known", "click", 0, 450), at: { cx: 0, cy: 0 } },
		];
		const placed = placeSteps(steps, new Set(["click", "drag", "outside"]), samples);
		expect(placed[0].at).toEqual({ cx: 0.5, cy: 0.6 });
		expect(placed[1]).toMatchObject({ at: { cx: 0.5, cy: 0.6 }, to: { cx: 0.8, cy: 0.6 } });
		expect(placed[2].at).toBeUndefined();
		expect(placed[3].at).toEqual({ cx: 0, cy: 0 });
	});
});
