import { describe, expect, it } from "vitest";
import type { AgentStep } from "../../../shared/agentSteps";
import type { ClipRegion } from "../types";
import { mapClips, sourceSpan } from "./mapClips";
import { mapTake, neededTime, type Take } from "./mapTake";
import { matchSteps } from "./matchSteps";

/** A click with the pointer's way before it and the app's reaction after it. */
const click = (id: string, pressMs: number): AgentStep => ({
	id,
	action: "click",
	startMs: pressMs - 400,
	pressMs,
	endMs: pressMs + 300,
});
const take = (durationMs: number, steps: AgentStep[], rest: Partial<Take> = {}): Take => ({
	durationMs,
	steps,
	...rest,
});

/** Clips one after the other, each as [source start, source end, speed]. */
function clips(...sources: [number, number, number?][]): ClipRegion[] {
	let startMs = 0;
	return sources.map(([sourceStartMs, end, speed = 1], index) => {
		const length = (end - sourceStartMs) / speed;
		startMs += length;
		return {
			id: `clip-${index + 1}`,
			startMs: startMs - length,
			endMs: startMs,
			sourceStartMs,
			speed,
		};
	});
}

/** What the new cut shows, in the same form. */
function newCut(from: Take, to: Take, old: ClipRegion[]) {
	const parts = mapTake(from, to, matchSteps(from.steps, to.steps), old);
	return mapClips(old, parts).clips.map((clip) => {
		const { startMs, endMs } = sourceSpan(clip);
		return clip.speed === 1 ? [startMs, endMs] : [startMs, endMs, clip.speed];
	});
}

describe("the same cut from a new take", () => {
	const old = take(10_000, [click("a", 2000), click("b", 6000)]);

	it("changes nothing when nothing changed", () => {
		for (const cut of [
			clips([0, 10_000]),
			clips([500, 2500], [5000, 9000]),
			clips([5000, 9000], [500, 2500, 2]),
		])
			expect(newCut(old, old, cut)).toEqual(
				cut.map((clip) => {
					const { startMs, endMs } = sourceSpan(clip);
					return clip.speed === 1 ? [startMs, endMs] : [startMs, endMs, clip.speed];
				}),
			);
	});

	it("puts extra waiting into the part that was cut out already", () => {
		// The app needed 3 s more after the first click.
		const slower = take(13_000, [click("a", 2000), click("b", 9000)]);
		expect(newCut(old, slower, clips([500, 2500], [5000, 9000]))).toEqual([
			[500, 2500],
			[8000, 12_000],
		]);
	});

	it("cuts extra waiting out where nothing happens", () => {
		const slower = take(13_000, [click("a", 2000), click("b", 9000)]);
		// In the middle of the pause between the two clicks.
		expect(newCut(old, slower, clips([0, 10_000]))).toEqual([
			[0, 4000],
			[7000, 13_000],
		]);
		// Something moves until 5 s, and from then on the picture is still.
		const still = { ...slower, quiet: [{ startMs: 5000, endMs: 8400 }] };
		expect(newCut(old, still, clips([0, 10_000]))).toEqual([
			[0, 5000],
			[8000, 13_000],
		]);
	});

	it("cuts it out of a part that was sped up", () => {
		const slower = take(16_000, [click("a", 2000), click("b", 12_000)]);
		// 2.5 s to 5.5 s ran at four times the speed.
		const sped = clips([0, 2500], [2500, 5500, 4], [5500, 10_000]);
		expect(newCut(old, slower, sped)).toEqual([
			[0, 2500],
			[2500, 4000, 4],
			[10_000, 11_500, 4],
			[11_500, 16_000],
		]);
	});

	it("drops the shortcut first when the app got faster", () => {
		const faster = take(8000, [click("a", 2000), click("b", 4000)]);
		expect(newCut(old, faster, clips([0, 2500], [2500, 5500, 4], [5500, 10_000]))).toEqual([
			[0, 2500],
			[2500, 3500, 4],
			[3500, 8000],
		]);
		// Without one, everything in between gets shorter alike.
		expect(newCut(old, faster, clips([0, 10_000]))).toEqual([[0, 8000]]);
		// A cut that isn't needed any more closes, and both sides meet.
		expect(newCut(old, faster, clips([500, 3000], [5000, 9000]))).toEqual([
			[500, 3000],
			[3000, 7000],
		]);
	});

	it("starts as late before the first step, and ends as early after the last", () => {
		const longer = take(20_000, [click("a", 7000), click("b", 11_000)]);
		expect(newCut(old, longer, clips([0, 10_000]))).toEqual([[5000, 15_000]]);
		expect(newCut(old, longer, clips([1500, 7000]))).toEqual([[6500, 12_000]]);
		const shorter = take(5500, [click("a", 1000), click("b", 5000)]);
		expect(newCut(old, shorter, clips([0, 10_000]))).toEqual([[0, 5500]]);
	});

	it("shows a new step with some room around it", () => {
		const more = take(16_000, [click("a", 2000), click("x", 7000), click("b", 12_000)]);
		// It fits where something was cut out, too.
		expect(newCut(old, more, clips([500, 2500], [5000, 9000]))).toEqual([
			[500, 2500],
			// From 600 ms before the pointer sets off until 600 ms after the app settled.
			[6000, 7900],
			[11_000, 15_000],
		]);
		expect(newCut(old, more, clips([0, 10_000]))).toEqual([
			[0, 3950],
			[6000, 7900],
			[9950, 16_000],
		]);
	});

	it("leaves a new step out when the steps around it were cut out", () => {
		const more = take(16_000, [click("a", 2000), click("x", 7000), click("b", 12_000)]);
		expect(newCut(old, more, clips([7000, 10_000]))).toEqual([[13_000, 16_000]]);
	});

	it("closes the hole that a missing step leaves", () => {
		const three = take(12_000, [click("a", 2000), click("x", 5000), click("b", 8000)]);
		const less = take(8000, [click("a", 2000), click("b", 4000)]);
		// 2.6 s stay with the first click and 2.7 s with the last: too much for the 2 s there are.
		expect(newCut(three, less, clips([0, 12_000]))).toEqual([[0, 8000]]);
		const slow = take(13_000, [click("a", 2000), click("b", 9000)]);
		expect(newCut(three, slow, clips([0, 12_000]))).toEqual([
			[0, 4600],
			[6300, 13_000],
		]);
	});

	it("plays clips in the order they were put in", () => {
		const slower = take(13_000, [click("a", 2000), click("b", 9000)]);
		expect(newCut(old, slower, clips([5000, 9000], [500, 2500]))).toEqual([
			[8000, 12_000],
			[500, 2500],
		]);
	});

	it("keeps what someone may have typed between two clicks", () => {
		const byHand = take(16_000, [click("a", 2000), click("b", 12_000)], { clicksOnly: true });
		expect(newCut(old, byHand, clips([0, 10_000]))).toEqual([[0, 16_000]]);
		const quiet = [{ startMs: 8000, endMs: 11_000 }];
		expect(newCut(old, { ...byHand, quiet }, clips([0, 10_000]))).toEqual([
			[0, 8000],
			[11_000, 16_000],
		]);
	});
});

describe("neededTime", () => {
	it("counts what the edit shows, and small cuts, but not the longest one", () => {
		const cut = clips([0, 2000], [2300, 3000], [5000, 9000, 2]);
		expect(neededTime({ startMs: 1000, endMs: 7000 }, cut)).toBe(4000);
		expect(neededTime({ startMs: 5000, endMs: 7000 }, cut)).toBe(2000);
	});
});
