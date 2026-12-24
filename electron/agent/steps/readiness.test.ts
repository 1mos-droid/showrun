import { describe, expect, it } from "vitest";
import type { AgentStep } from "../../../src/shared/agentSteps";
import { type Drawn, paint } from "./drawnScreen";
import { findWindow } from "./findWindow";
import { edgesOf, overviewOf } from "./looks";
import { reactionOf, reactionTimes } from "./readiness";

const labels = (words: string[], y = 40) =>
	words.map((text, index) => ({ text, x: 40, y: y + index * 30 }));
const page: Drawn = { labels: labels(["Projects", "Website launch", "Quarterly report"]) };
const dialog: Drawn = {
	labels: labels(
		["Create a new project for the team", "Its name is shown to everyone", "Create"],
		150,
	),
};
const overview = (drawn: Drawn) => overviewOf(edgesOf(paint(drawn)));

describe("whether an app is ready", () => {
	const opened = { before: overview(page), after: overview(dialog) };
	const now = (after: Drawn) =>
		reactionOf(opened, { before: overview(page), after: overview(after) });

	it("compares what a click changed with what it changed last time", () => {
		expect(now(dialog)).toBe("as before");
		expect(now({ ...dialog, dark: true })).toBe("as before");
		expect(now(page)).toBe("none");
		// A caret isn't a dialog.
		expect(now({ labels: [...(page.labels ?? []), { text: "l", x: 300, y: 300 }] })).toBe(
			"none",
		);
		const other = labels(
			["Name your project", "Everyone can see it", "Choose a colour", "Save"],
			240,
		);
		expect(now({ labels: other })).toBe("different");
	});

	it("expects nothing after a step that changed nothing", () => {
		const same = { before: overview(page), after: overview(page) };
		expect(reactionOf(same, same)).toBe("as before");
	});

	it("still sees whether something happened in a window of another size", () => {
		const wide = (drawn: Drawn) => overview({ ...drawn, width: 900 });
		const before = wide(page);
		expect(reactionOf(opened, { before, after: before })).toBe("none");
		expect(reactionOf(opened, { before, after: wide(dialog) })).toBe("different");
		expect(reactionOf(null, { before: null, after: before })).toBe("different");
	});

	it("tells how long the app was busy before each step", () => {
		const step = (id: string, startMs: number, pressMs: number): AgentStep => ({
			id,
			action: "click",
			startMs,
			endMs: pressMs + 50,
			pressMs,
		});
		const steps = [step("a", 500, 1000), step("b", 5000, 5400), step("c", 6000, 6400)];
		const still = [
			{ startMs: 0, endMs: 500 },
			// A page loaded for two seconds, with a short stop in between.
			{ startMs: 1500, endMs: 1700 },
			{ startMs: 3000, endMs: 4950 },
		];
		expect(Object.fromEntries(reactionTimes(steps, still))).toEqual({ a: 0, b: 2000, c: 600 });
	});
});

describe("finding a window again", () => {
	const window = (address: string, title: string, appClass = "") => ({
		address,
		title,
		appClass,
		monitor: "",
		workspace: "",
		focused: false,
	});

	it("goes by its app and its title, which may name another document now", () => {
		const windows = [
			window("1", "Untitled 2 - Notes", "notes"),
			window("2", "Plans - Notes", "notes"),
			window("3", "Plans - Browser", "browser"),
		];
		expect(findWindow(windows, { title: "Plans - Notes", app: "notes" })?.address).toBe("2");
		expect(findWindow(windows, { title: "Untitled 1 - Notes", app: "notes" })?.address).toBe(
			"1",
		);
		expect(findWindow(windows, { title: "Anything", app: "Browser" })?.address).toBe("3");
		expect(findWindow(windows, { title: "Calculator" })).toBeNull();
		expect(findWindow([], { title: "Notes" })).toBeNull();
	});
});
