import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
	AGENT_STEP_ACTIONS,
	type AgentStep,
	type AgentStepsFile,
	planNextTake,
	readAgentSteps,
} from "./agentSteps";

const click: AgentStep = {
	id: "a1",
	action: "click",
	startMs: 1000,
	endMs: 1400,
	note: "Open it",
	label: "New project",
	at: { cx: 0.5, cy: 0.25 },
	box: { x: 0.45, y: 0.2, width: 0.1, height: 0.1 },
	button: "left",
	count: 1,
};

describe("readAgentSteps", () => {
	it("gives the steps of version 1 lasting ids", () => {
		const old = {
			version: 1,
			target: { kind: "window", title: "Notes" },
			steps: [
				{ action: "chapter", startMs: 0, endMs: 0, note: "Start" },
				{ action: "click", startMs: 1200, endMs: 1500, at: { cx: 0.5, cy: 0.5 } },
			],
		};
		const file = readAgentSteps(old);
		expect(file).toEqual({
			version: 2,
			target: { kind: "window", title: "Notes" },
			steps: [
				{ ...old.steps[0], id: "1-0" },
				{ ...old.steps[1], id: "2-1200" },
			],
		});
		expect(readAgentSteps(old)).toEqual(file);
	});

	it("leaves out what makes no sense and keeps the rest", () => {
		const file = readAgentSteps({
			version: 2,
			target: { kind: "planet", name: "Mars" },
			steps: [
				{ id: "b", action: "click", startMs: 900, endMs: 100, at: { cx: "left", cy: 1 } },
				{ id: "x", action: "explode", startMs: 5, endMs: 6 },
				{ id: "y", action: "click", endMs: 6 },
				null,
				{
					id: "b",
					action: "type",
					startMs: 300,
					endMs: 400,
					text: "hunter2",
					secret: true,
				},
			],
		});
		expect(file).toEqual({
			version: 2,
			steps: [
				// In order of time, never ending before it starts, and never with private text.
				{ id: "b+", action: "type", startMs: 300, endMs: 400, secret: true },
				{ id: "b", action: "click", startMs: 900, endMs: 900 },
			],
		});
	});

	it("says no to other files and to newer versions", () => {
		for (const value of [null, [], "steps", { version: 2 }, { version: 3, steps: [] }])
			expect(readAgentSteps(value)).toBeNull();
	});

	it("reads back whatever it returned", () => {
		const step = fc.record(
			{
				id: fc.string(),
				action: fc.constantFrom(...AGENT_STEP_ACTIONS, "nonsense"),
				startMs: fc.oneof(fc.integer(), fc.double(), fc.constant("soon")),
				endMs: fc.integer(),
				pressMs: fc.oneof(fc.integer(), fc.string()),
				note: fc.string(),
				label: fc.oneof(fc.string(), fc.integer()),
				at: fc.record({ cx: fc.double(), cy: fc.double() }),
				box: fc.record({
					x: fc.double({ min: -1, max: 2 }),
					y: fc.double({ min: -1, max: 2 }),
					width: fc.double({ min: -1, max: 2 }),
					height: fc.double({ min: -1, max: 2 }),
				}),
				button: fc.constantFrom("left", "right", "side"),
				secret: fc.boolean(),
				text: fc.string(),
			},
			{ requiredKeys: [] },
		);
		fc.assert(
			fc.property(fc.array(step), fc.option(fc.array(step)), (steps, next) => {
				const file = readAgentSteps({ version: 2, steps, next }) as AgentStepsFile;
				expect(readAgentSteps(JSON.parse(JSON.stringify(file)))).toEqual(file);
				expect(new Set(file.steps.map(({ id }) => id)).size).toBe(file.steps.length);
				for (const { startMs, endMs, pressMs = startMs } of file.steps)
					expect(startMs <= pressMs && pressMs <= endMs).toBe(true);
			}),
		);
	});
});

describe("planNextTake", () => {
	const wait: AgentStep = { id: "w", action: "wait", startMs: 2000, endMs: 2750 };

	it("does the same again, without the old times", () => {
		const { startMs: _, endMs: __, ...planned } = click;
		expect(planNextTake({ version: 2, steps: [{ ...click, pressMs: 1300 }, wait] })).toEqual([
			planned,
			{ id: "w", action: "wait", durationMs: 750 },
		]);
	});

	it("follows the changed plan once there is one", () => {
		const next = [{ id: "a1", action: "click" as const, label: "Create project" }];
		expect(planNextTake({ version: 2, steps: [click], next })).toEqual(next);
	});
});
