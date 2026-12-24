import { describe, expect, it } from "vitest";
import type { PlannedStep } from "../../src/shared/agentSteps";
import { readDemoScript, type ScriptStep } from "./demoScript";
import { planFromScript, privateVariable } from "./scriptPlan";
import { writeDemoScript } from "./writeScript";

const box = { x: 0.8, y: 0.02, width: 0.1, height: 0.05 };
const old: PlannedStep[] = [
	{ id: "a", action: "chapter", note: "Create a project" },
	{ id: "b", action: "click", label: "New project", at: { cx: 0.85, cy: 0.04 }, box },
	{ id: "c", action: "type", text: "Website" },
	{ id: "d", action: "keys", keys: "enter" },
	{ id: "e", action: "wait", durationMs: 1500 },
	{
		id: "f",
		action: "click",
		label: "Open",
		at: { cx: 0.9, cy: 0.512345 },
		box,
		near: { text: "Budget", box },
	},
	{ id: "g", action: "click", at: { cx: 0.123456, cy: 0.654321 } },
	{ id: "h", action: "type", secret: true },
];

const read = (steps: string) => readDemoScript(`record: screen\nsteps:\n${steps}`).steps;
const ids = (steps: ScriptStep[]) => steps.map(({ id }) => id);

describe("planFromScript", () => {
	it("gives back every step of a take that was saved as a script", () => {
		const text = writeDemoScript({ look: "demo.showrun", steps: old });
		const plan = planFromScript(readDemoScript(text).steps, old);
		expect(plan).toEqual([
			...old.slice(0, 3),
			{ ...old[3], keys: "Enter" },
			...old.slice(4, 7),
			{ ...old[7], private: "text" },
		]);
	});

	it("knows the steps around new, changed and missing ones", () => {
		const plan = planFromScript(
			read(`
  - click: New project
  - type: Website relaunch
  - click: Create
  - click: Open
    near: Budget
  - press: Escape`),
			old,
		);
		expect(ids(plan)).toEqual(["b", "c", "script-3", "f", "script-5"]);
		expect(plan[1].text).toBe("Website relaunch");
		expect(plan[2]).not.toHaveProperty("at");
	});

	it("looks for a button with another name where it was", () => {
		const [, step] = planFromScript(read("  - chapter: Create a project\n  - click: Add"), old);
		expect(step).toEqual({
			id: "b",
			action: "click",
			label: "Add",
			at: { cx: 0.85, cy: 0.04 },
		});
	});

	it("looks beside the text that the script says now", () => {
		const [step] = planFromScript(read("  - click: Open\n    near: Website"), old);
		expect(step).toMatchObject({ id: "f", label: "Open", nearText: "Website" });
		expect(step).not.toHaveProperty("near");
	});

	it("takes a new place from the script", () => {
		const steps = read("  - click:\n    at: 12.35% 65.43%\n  - click:\n    at: 50% 50%");
		const plan = planFromScript(steps, old.slice(6, 7));
		expect(plan.map(({ id, at }) => [id, at])).toEqual([
			["g", { cx: 0.123456, cy: 0.654321 }],
			["script-2", { cx: 0.5, cy: 0.5 }],
		]);
	});

	it("never gives two steps the same id", () => {
		const before: PlannedStep[] = [
			{ id: "script-2", action: "click", label: "Save" },
			{ id: "script-2+", action: "click", label: "Close" },
		];
		const plan = planFromScript(
			read("  - click: Save\n  - type: Hi\n  - click: Close"),
			before,
		);
		expect(ids(plan)).toEqual(["script-2", "script-2++", "script-2+"]);
	});

	it("plays a script on its own", () => {
		const steps = read("  - click: Save\n  - wait: 1s");
		expect(planFromScript(steps, [])).toEqual(steps);
	});
});

describe("privateVariable", () => {
	it.each([
		["password", "SHOWRUN_TEXT_PASSWORD"],
		["mail password-2", "SHOWRUN_TEXT_MAIL_PASSWORD_2"],
	])("turns %s into %s", (name, variable) => {
		expect(privateVariable(name)).toBe(variable);
	});
});
