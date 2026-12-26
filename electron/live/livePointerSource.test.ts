import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LivePoint } from "../../src/shared/live";
import type { CursorTelemetryPoint } from "../ipc/types";

const desk = vi.hoisted(() => ({
	place: { cx: 0.5, cy: 0.5 } as { cx: number; cy: number } | null,
	isInside: true,
	listener: null as ((sample: CursorTelemetryPoint) => void) | null,
}));
const type = vi.hoisted(() => ({ currentCursorVisualType: "arrow" }));
vi.mock("../ipc/state", () => type);
vi.mock("../ipc/cursor/telemetry", () => ({
	getNormalizedCursorPoint: () => desk.place,
	isPointerInCapture: () => desk.isInside,
	atCursorCaptureTime: (timeMs: number) => 1000 + timeMs,
	listenToCursorSamples: (listener: typeof desk.listener) => {
		desk.listener = listener;
	},
}));

import { followLivePointer } from "./livePointerSource";

let told: LivePoint[][];
let source: ReturnType<typeof followLivePointer>;
beforeEach(() => {
	vi.useFakeTimers({ now: 1000 });
	Object.assign(desk, { place: { cx: 0.5, cy: 0.5 }, isInside: true, listener: null });
	type.currentCursorVisualType = "arrow";
	told = [];
	source = followLivePointer((points) => told.push(points));
});
afterEach(() => {
	source.stop();
	vi.useRealTimers();
});

const click = (timeMs: number): CursorTelemetryPoint => ({
	timeMs,
	cx: 0.2,
	cy: 0.3,
	interactionType: "click",
	mouseButton: 1,
});

describe("where the pointer is for live mode", () => {
	it("says at once that it is there", () => {
		expect(told).toEqual([[expect.objectContaining({ atMs: 1000, cursorVisible: true })]]);
	});

	it("says nothing while it rests, and then until when it did", () => {
		vi.advanceTimersByTime(800);
		expect(told).toHaveLength(1);
		desk.place = { cx: 0.6, cy: 0.5 };
		vi.advanceTimersByTime(16);
		expect(told).toHaveLength(2);
		const [still, moved] = told[1];
		expect(still).toMatchObject({ atMs: 1800, cx: 0.5 });
		expect(moved).toMatchObject({ atMs: 1816, cx: 0.6 });
	});

	it("only tells the new place while it moves on", () => {
		for (const cx of [0.6, 0.7, 0.8]) {
			desk.place = { cx, cy: 0.5 };
			vi.advanceTimersByTime(16);
		}
		expect(told.slice(2).map((points) => points.length)).toEqual([1, 1]);
	});

	it("tells when it looks different", () => {
		type.currentCursorVisualType = "pointer";
		vi.advanceTimersByTime(16);
		expect(told[1][0]).toMatchObject({ cursorType: "pointer" });
	});

	it("tells that it left, but not where to", () => {
		desk.isInside = false;
		desk.place = { cx: 1, cy: 0.9 };
		vi.advanceTimersByTime(160);
		expect(told.slice(1)).toEqual([[{ atMs: 1016, cx: 0.5, cy: 0.5, cursorVisible: false }]]);
		desk.isInside = true;
		vi.advanceTimersByTime(16);
		expect(told[2]).toEqual([expect.objectContaining({ cx: 1, cursorVisible: true })]);
	});

	it("tells a click at once, with its own time", () => {
		vi.advanceTimersByTime(100);
		desk.listener?.(click(95));
		const last = told[told.length - 1];
		expect(last).toEqual([
			{ atMs: 1095, cx: 0.2, cy: 0.3, interactionType: "click", mouseButton: 1 },
		]);
	});

	it("says nothing about clicks on the rest of the desktop, but lets a button go there", () => {
		desk.isInside = false;
		vi.advanceTimersByTime(16);
		const before = told.length;
		desk.listener?.(click(20));
		expect(told).toHaveLength(before);
		desk.listener?.({ ...click(30), interactionType: "mouseup" });
		expect(told).toHaveLength(before + 1);
	});

	it("says for the zoom key where the pointer is, or was before it left", () => {
		desk.place = { cx: 0.6, cy: 0.4 };
		vi.advanceTimersByTime(160);
		const point = { atMs: 1160, cx: 0.6, cy: 0.4, interactionType: "manual-zoom" };
		expect(source.zoomPoint()).toEqual(point);
		desk.isInside = false;
		desk.place = { cx: 1, cy: 0.9 };
		vi.advanceTimersByTime(160);
		expect(source.zoomPoint()).toEqual({ ...point, atMs: 1320 });
	});

	it("means the middle when nobody knows the pointer", () => {
		source.stop();
		desk.place = null;
		source = followLivePointer(() => undefined);
		expect(source.zoomPoint()).toMatchObject({ cx: 0.5, cy: 0.5 });
	});

	it("stops", () => {
		source.stop();
		desk.place = { cx: 0, cy: 0 };
		vi.advanceTimersByTime(100);
		expect(told).toHaveLength(1);
		expect(desk.listener).toBeNull();
	});
});
