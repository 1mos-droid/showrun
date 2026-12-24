import { describe, expect, it } from "vitest";
import type { AgentStep } from "../../../shared/agentSteps";
import type { ClipRegion } from "../types";
import { paceOf } from "./pace";

const click = (id: string, pressMs: number): AgentStep => ({
	id,
	action: "click",
	startMs: pressMs - 300,
	pressMs,
	endMs: pressMs + 100,
});
const chapter: AgentStep = { id: "c", action: "chapter", startMs: 900, endMs: 900, note: "One" };
const typing: AgentStep = { id: "b", action: "type", startMs: 6000, endMs: 7000, text: "Website" };
const take = { steps: [click("a", 1000), chapter, typing, click("d", 9000)], durationMs: 12_000 };
const clip = (id: string, startMs: number, endMs: number, sourceStartMs: number, speed = 1) =>
	({ id, startMs, endMs, sourceStartMs, speed }) as ClipRegion;
const times = (pace: ReturnType<typeof paceOf>) => [...pace.before.entries()];

describe("how fast the next take goes", () => {
	it("keeps pauses short when no edit asks for more", () => {
		const pace = paceOf(take, take.steps);
		expect(times(pace)).toEqual([
			["a", 1000],
			["b", 1500],
			["d", 1500],
		]);
		expect(pace.tailMs).toBe(1500);
	});

	it("gives the edited video all the time that it shows", () => {
		// Shown from 0.5 s; 2 to 5 s are cut out; the rest is at double speed.
		const clips = [clip("clip-1", 0, 1500, 500), clip("clip-2", 1500, 5000, 5000, 2)];
		const pace = paceOf(take, take.steps, clips);
		expect(times(pace)).toEqual([
			["a", 500],
			// 5 s in the recording, without the 3 s that nobody sees.
			["b", 2000],
			["d", 2000],
		]);
		expect(pace.tailMs).toBe(3000);
	});

	it("doesn't wait for steps that are gone or in another order", () => {
		const [a, , b, d] = take.steps;
		const added = { id: "new", action: "keys" as const, keys: "enter" };
		expect(times(paceOf(take, [a, d]))).toEqual([
			["a", 1000],
			["d", 700],
		]);
		expect(times(paceOf(take, [b, a, added, d]))).toEqual([
			["b", 700],
			["a", 700],
			["new", 700],
			["d", 700],
		]);
		expect(paceOf(take, [d, a]).tailMs).toBe(1500);
		expect(times(paceOf({ steps: [], durationMs: 0 }, [added]))).toEqual([["new", 700]]);
	});
});
