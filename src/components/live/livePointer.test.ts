import { describe, expect, it } from "vitest";
import type { CursorTelemetryPoint } from "@/components/video-editor/types";
import {
	getCursorIdleIntervals,
	normalizeCursorIdleHideSettings,
} from "@/components/video-editor/videoPlayback/cursorIdleVisibility";
import { interpolateCursorPosition } from "@/components/video-editor/videoPlayback/cursorPosition";
import { getCursorPressState } from "@/components/video-editor/videoPlayback/cursorPress";
import { LivePointer } from "./livePointer";

const START = 1_000_000;
const move = (ms: number, cx = 0.5, cy = 0.5) => ({ atMs: START + ms, cx, cy });

function pointer() {
	const live = new LivePointer(START);
	live.add([{ ...move(0, 0.1, 0.1), cursorVisible: true }]);
	return live;
}
const times = (points: CursorTelemetryPoint[]) => points.map((point) => point.timeMs);

describe("the pointer of a live picture", () => {
	it("isn't there before anything is known about it", () => {
		const points = new LivePointer(START).at(10);
		expect(points).toHaveLength(1);
		expect(interpolateCursorPosition(points, 10)).toBeNull();
	});

	it("rests where it was last", () => {
		const live = pointer();
		live.add([move(100, 0.7, 0.2)]);
		expect(times(live.at(900))).toEqual([0, 100, 900]);
		expect(interpolateCursorPosition(live.at(900), 900)).toEqual({ cx: 0.7, cy: 0.2 });
	});

	it("puts a click that is told late where it belongs", () => {
		const live = pointer();
		live.add([move(100), move(120)]);
		live.add([{ ...move(110), interactionType: "click", mouseButton: 1 }]);
		expect(times(live.at(120))).toEqual([0, 100, 110, 120]);
	});

	it("can fade away once it has rested long enough", () => {
		const live = pointer();
		live.add([move(200, 0.4)]);
		const settings = normalizeCursorIdleHideSettings({ enabled: true, idleThresholdMs: 2000 });
		expect(getCursorIdleIntervals(live.at(2100), settings)).toEqual([]);
		const [rest] = getCursorIdleIntervals(live.at(2300), settings);
		expect(rest.startMs).toBe(200);
		expect(rest.endMs).toBeGreaterThanOrEqual(2300);
	});

	it("remembers seconds, not hours", () => {
		const live = pointer();
		for (let ms = 16; ms < 3_600_000; ms += 16) live.add([move(ms, (ms % 1000) / 1000)]);
		const points = live.at(3_600_000);
		expect(points.length).toBeLessThan(500);
		// It came in an hour ago, and is still there.
		expect(interpolateCursorPosition(points, 3_600_000)).not.toBeNull();
	});

	it("keeps a button down that was pressed long ago", () => {
		const live = pointer();
		live.add([{ ...move(10), interactionType: "click", mouseButton: 1 }]);
		live.add([{ ...move(20), interactionType: "right-click", mouseButton: 2 }]);
		live.add([{ ...move(30), interactionType: "mouseup", mouseButton: 2 }]);
		for (let ms = 40; ms < 30_000; ms += 16) live.add([move(ms)]);
		const held = live.at(30_000);
		expect(held.filter((point) => point.mouseButton)).toHaveLength(1);
		expect(getCursorPressState(held, 30_000, 200).pressed).toBe(true);
		live.add([{ ...move(30_010), interactionType: "mouseup", mouseButton: 1 }]);
		expect(getCursorPressState(live.at(30_020), 30_020, 200).pressed).toBe(false);
	});

	it("stays away after it left the shared window", () => {
		const live = pointer();
		live.add([{ ...move(100), cursorVisible: false }]);
		live.add([{ ...move(20_000), interactionType: "mouseup", mouseButton: 1 }]);
		expect(interpolateCursorPosition(live.at(20_100), 20_100)).toBeNull();
		live.add([{ ...move(20_200, 0.3, 0.3), cursorVisible: true }]);
		expect(interpolateCursorPosition(live.at(20_300), 20_300)).toEqual({ cx: 0.3, cy: 0.3 });
	});

	it("gives a new list every time, because the renderer remembers lists", () => {
		const live = pointer();
		expect(live.at(0)).not.toBe(live.at(0));
	});

	it("forgets everything for something else", () => {
		const live = pointer();
		live.clear();
		expect(interpolateCursorPosition(live.at(10), 10)).toBeNull();
	});
});
