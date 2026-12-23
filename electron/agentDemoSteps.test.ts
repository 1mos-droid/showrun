import { describe, expect, it } from "vitest";
import { type AgentStep, planNextTake } from "../src/shared/agentSteps";
import { type BrowserDriver, play, type Script, validate } from "./agentDemoScript";
import { demoFromPlan, stepsOfDemo } from "./agentDemoSteps";

const script: Script = {
	url: "https://example.com/projects",
	steps: [
		{ action: "type", target: "#search", text: "Garden" },
		{ action: "click", target: { cx: 0.25, cy: 0.5 } },
		{ action: "hover", target: "#menu" },
		{ action: "drag", target: "#slider", to: { cx: 0.7, cy: 0.4 }, durationMs: 150 },
		{ action: "select", target: "#sort", value: "name" },
		{ action: "scroll", deltaY: 400 },
		{ action: "wait", durationMs: 60 },
		{ action: "navigate", path: "/pricing" },
	],
};
const driver: BrowserDriver = {
	locate: async (selector) => ({ x: 100 * selector.length, y: 360 }),
	dispatch: async () => undefined,
	type: async () => undefined,
	select: async () => undefined,
	navigate: async () => undefined,
};

/** Plays without waiting for real: a clock of its own that every reading moves on. */
async function record() {
	const start = performance.now();
	return play(script, driver, () => performance.now() - start, new AbortController().signal);
}

describe("the steps of a web demo", () => {
	it("say what was done where, and make the same script again", { timeout: 20_000 }, async () => {
		const played = await record();
		const file = stepsOfDemo(script, played);
		expect(file.target).toEqual({
			kind: "web",
			url: script.url,
			size: { width: 1280, height: 720 },
		});
		expect(file.steps.map(({ action }) => action)).toEqual([
			"type",
			"click",
			"move",
			"drag",
			"select",
			"scroll",
			"wait",
			"navigate",
		]);
		const [typed, clicked, , dragged] = file.steps;
		expect(typed).toMatchObject({
			selector: "#search",
			text: "Garden",
			at: { cx: 700 / 1280, cy: 0.5 },
		});
		expect(clicked.at?.cx).toBeCloseTo(0.25, 2);
		expect(clicked.selector).toBeUndefined();
		expect(dragged.to?.cx).toBeCloseTo(0.7, 2);
		expect(new Set(file.steps.map(({ id }) => id)).size).toBe(8);

		const again = demoFromPlan(script.url, planNextTake(file));
		validate(again);
		expect(again.steps.map(({ action }) => action)).toEqual(
			script.steps.map(({ action }) => action),
		);
		expect(again.steps[0]).toEqual(script.steps[0]);
		expect(again.steps[4]).toEqual(script.steps[4]);

		// Played again with a chapter: ids and notes stay, and it starts with its step.
		const [first, second, ...rest] = planNextTake(file);
		const plan = [
			{ ...first, note: "Find it" },
			{ id: "open", action: "chapter" as const, note: "Open it" },
			second,
			...rest,
		];
		const next: AgentStep[] = stepsOfDemo(demoFromPlan(script.url, plan), played, plan).steps;
		expect(next.map(({ id }) => id)).toEqual(plan.map(({ id }) => id));
		expect(next[0].note).toBe("Find it");
		expect(next[1]).toMatchObject({ note: "Open it", startMs: clicked.startMs });
	});

	it("rejects what a web page can't be asked to do", () => {
		const plan = (step: object) => () =>
			demoFromPlan(script.url, [{ id: "a", ...step } as never]);
		expect(plan({ action: "keys", keys: "ctrl+s", note: "Save" })).toThrow(
			"A web demo can't play this step: keys (Save).",
		);
		expect(plan({ action: "click", selector: "#a", button: "right" })).toThrow();
		expect(plan({ action: "type", text: "no place" })).toThrow();
	});
});
