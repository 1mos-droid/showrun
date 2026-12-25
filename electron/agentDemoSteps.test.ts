import { describe, expect, it } from "vitest";
import { type AgentStep, type PlannedStep, planNextTake } from "../src/shared/agentSteps";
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
		expect(plan({ action: "drag", at: { cx: 0, cy: 0 } })).toThrow();
	});
});

describe("steps that are found by what they say", () => {
	const plan = (step: object) =>
		demoFromPlan(script.url, [{ id: "a", ...step } as PlannedStep]).steps[0];

	it("look for the words, and take the old place only when those may be misread", () => {
		const at = { cx: 0.5, cy: 0.5 };
		const box = { x: 0.4, y: 0.4, width: 0.2, height: 0.2 };
		const save = { action: "click", label: "Save" };
		expect(plan({ ...save, nearText: "Budget" })).toEqual({
			action: "click",
			target: { label: "Save", near: "Budget" },
		});
		expect(plan({ ...save, at, box })).toMatchObject({
			target: { label: "Save", at, isRead: true },
		});
		expect(plan({ ...save, at, selector: "#save" })).toMatchObject({ target: "#save" });
		expect(plan({ action: "type", text: "Ada" })).toEqual({ action: "type", text: "Ada" });
	});

	it("keep the words for the next take", async () => {
		const said: Script = {
			url: script.url,
			steps: [
				{ action: "click", target: { label: "Name" } },
				{ action: "type", text: "Ada" },
			],
		};
		validate(said);
		const start = performance.now();
		const played = await play(
			said,
			{ ...driver, locate: async () => ({ x: 640, y: 360 }) },
			() => performance.now() - start,
			new AbortController().signal,
		);
		const [clicked, typed] = stepsOfDemo(said, played).steps;
		expect(clicked).toMatchObject({ label: "Name", at: { cx: 0.5, cy: 0.5 } });
		expect(typed.pressMs).toBeUndefined();
	});
});

describe("the steps of a phone demo", () => {
	it("keep the phone, so the next take is on the same one", { timeout: 20_000 }, async () => {
		const phone: Script = {
			url: "recordly:demo",
			device: "compact-punch-hole",
			steps: [{ action: "click", target: { cx: 0.5, cy: 0.5 } }],
		};
		const start = performance.now();
		const played = await play(
			phone,
			{ ...driver, touch: async () => undefined },
			() => performance.now() - start,
			new AbortController().signal,
			{ viewport: { width: 360, height: 800 }, touch: true },
		);
		const file = stepsOfDemo(phone, played, undefined, { width: 360, height: 800 });
		expect(file.target).toEqual({
			kind: "web",
			url: "recordly:demo",
			size: { width: 360, height: 800 },
			device: "compact-punch-hole",
		});
		expect(file.steps[0].at).toEqual({ cx: 0.5, cy: 0.5 });
		const next = demoFromPlan(phone.url, planNextTake(file), "compact-punch-hole");
		expect(next.device).toBe("compact-punch-hole");
		validate(next);
	});

	it("swipe as far and to the side as the agent's finger did", () => {
		const again = (step: object) =>
			demoFromPlan(
				"recordly:demo",
				[{ id: "a", action: "scroll", ...step }],
				"rounded-notch",
			);
		// Fifty wheel notches, the most at once.
		const far = again({ dx: 0, dy: 5000 });
		expect(far.steps).toEqual([{ action: "scroll", deltaY: 5000 }]);
		validate(far);
		const aside = again({ dx: -300, dy: 0 });
		expect(aside.steps).toEqual([{ action: "scroll", deltaY: 0, deltaX: -300 }]);
		validate(aside);
		expect(() => validate(again({ dx: 0, dy: 5001 }))).toThrow();
	});
});
