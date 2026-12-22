import { describe, expect, it, vi } from "vitest";
import {
	createMacInput,
	macButtonScript,
	macFocusScript,
	macGlideScript,
	macKeysScript,
	macScrollScript,
	macTypeScript,
} from "./macInput";

/** Runs a script against stand-ins for JXA's globals and records the Quartz and System Events calls. */
function runJxa(script: string) {
	const calls: unknown[][] = [];
	const record =
		(name: string, result?: unknown) =>
		(...args: unknown[]) => {
			calls.push([name, ...args]);
			return result ?? { name };
		};
	const $ = {
		CGPointMake: (x: number, y: number) => ({ x, y }),
		CGEventCreateMouseEvent: record("mouse"),
		CGEventSetIntegerValueField: record("field"),
		CGEventPost: record("post"),
		CGEventCreate: () => ({}),
		CGEventGetLocation: () => ({ x: 7, y: 9 }),
		CGEventSetType: record("type"),
	};
	const systemEvents = { keystroke: record("keystroke"), keyCode: record("keyCode") };
	const Application = (name: string) =>
		name === "System Events" ? systemEvents : { activate: record(`activate ${name}`) };
	const ObjC = { import: vi.fn() };
	const delay = record("delay");
	new Function("ObjC", "$", "Application", "delay", script)(ObjC, $, Application, delay);
	return calls;
}

describe("macOS scripts", () => {
	it("glides with mouse-moved events, or drag events while a button is held", () => {
		const moves = runJxa(
			macGlideScript(
				[
					{ x: 1, y: 2 },
					{ x: 3.6, y: 4 },
				],
				16,
			),
		);
		expect(moves.filter((call) => call[0] === "mouse")).toEqual([
			["mouse", null, 5, { x: 1, y: 2 }, 0],
			["mouse", null, 5, { x: 4, y: 4 }, 0],
		]);
		expect(moves).toContainEqual(["delay", 0.016]);
		const drag = runJxa(macGlideScript([{ x: 5, y: 5 }], 16, "left"));
		expect(drag[0]).toEqual(["mouse", null, 6, { x: 5, y: 5 }, 0]);
	});

	it("double clicks with the click count on each click, where the pointer is", () => {
		const calls = runJxa(macButtonScript("left", "click", 2));
		expect(calls.filter((call) => call[0] === "mouse")).toEqual([
			["mouse", null, 1, { x: 7, y: 9 }, 0],
			["mouse", null, 2, { x: 7, y: 9 }, 0],
			["mouse", null, 1, { x: 7, y: 9 }, 0],
			["mouse", null, 2, { x: 7, y: 9 }, 0],
		]);
		expect(calls.filter((call) => call[0] === "field").map((call) => call[3])).toEqual([
			1, 1, 2, 2,
		]);
		const right = runJxa(macButtonScript("right", "down"));
		expect(right[0]).toEqual(["mouse", null, 3, { x: 7, y: 9 }, 1]);
	});

	it("scrolls down and right as positive numbers, with no variadic call", () => {
		const script = macScrollScript(2, 3);
		expect(script).not.toContain("CGEventCreateScrollWheelEvent");
		expect(runJxa(script)).toEqual([
			["type", {}, 22],
			["field", {}, 11, -3],
			["field", {}, 12, -2],
			["post", 0, {}],
		]);
	});

	it("types text and presses chords through System Events", () => {
		expect(runJxa(macTypeScript('say "hi"\nok\tdone'))).toEqual([
			["keystroke", 'say "hi"'],
			["keyCode", 36],
			["keystroke", "ok"],
			["keyCode", 48],
			["keystroke", "done"],
		]);
		expect(runJxa(macKeysScript({ modifiers: ["super", "shift"], key: "4" }))).toEqual([
			["keystroke", "4", { using: ["command down", "shift down"] }],
		]);
		expect(runJxa(macKeysScript({ modifiers: [], key: "enter" }))).toEqual([
			["keyCode", 36, { using: [] }],
		]);
		expect(() => macKeysScript({ modifiers: [], key: "insert" })).toThrow();
		expect(runJxa(macFocusScript("Notes"))).toEqual([["activate Notes"]]);
	});

	it("keeps quotes in text from breaking out of the script", () => {
		const script = macTypeScript('"); Application("Finder").delete(); ("');
		expect(runJxa(script)).toEqual([["keystroke", '"); Application("Finder").delete(); ("']]);
	});
});

describe("createMacInput", () => {
	it("drags while a button is held and finds the app for a window", async () => {
		const scripts: string[] = [];
		const input = createMacInput({
			appForWindow: async () => "TextEdit",
			exec: async (script) => {
				scripts.push(script);
			},
		});
		await input.button("left", "down");
		await input.glide([{ x: 1, y: 1 }], 16);
		await input.button("left", "up");
		await input.glide([{ x: 2, y: 2 }], 16);
		expect(scripts[1]).toContain("post(6,");
		expect(scripts[3]).toContain("post(5,");
		await input.focus({
			address: "window:1:0",
			appClass: "",
			title: "Notes",
			monitor: "",
			workspace: "",
			focused: false,
		});
		expect(scripts.at(-1)).toBe('Application("TextEdit").activate();');
	});
});
