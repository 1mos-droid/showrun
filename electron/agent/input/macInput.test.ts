import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { startLineHelper } from "./lineHelper";
import { fakeHelperProcess } from "./lineHelper.fixture";
import { createMacInput, macKeysCommand, macMoveCommand, macWindowNumber } from "./macInput";

const window = (address: string) => ({
	address,
	appClass: "",
	title: "Notes",
	monitor: "",
	workspace: "",
	focused: false,
});

describe("macOS commands", () => {
	it("names keys by code and characters by themselves, for the layout in use", () => {
		expect(macKeysCommand({ modifiers: ["super", "shift"], key: "4" })).toBe(
			"keys super,shift char:4",
		);
		expect(macKeysCommand({ modifiers: [], key: "enter" })).toBe("keys - code:36");
		expect(macKeysCommand({ modifiers: ["alt"], key: "space" })).toBe("keys alt code:49");
		expect(macKeysCommand({ modifiers: ["super"], key: "+" })).toBe("keys super char:+");
		expect(() => macKeysCommand({ modifiers: [], key: "insert" })).toThrow();
	});

	it("sends a whole path at once, in whole points", () => {
		expect(
			macMoveCommand(
				[
					{ x: 1, y: 2 },
					{ x: -3.6, y: 4.4 },
				],
				16,
			),
		).toBe("move 16 1,2 -4,4");
	});

	it("reads the window number from a source id", () => {
		expect(macWindowNumber("window:512:0")).toBe("512");
		expect(() => macWindowNumber("screen:1:0")).toThrow();
	});

	it("only sends commands the helper knows", () => {
		const helper = readFileSync(
			path.resolve(import.meta.dirname, "../../native/InputHelper.swift"),
			"utf8",
		);
		for (const command of ["move", "button", "scroll", "type", "keys", "focus"])
			expect(helper).toContain(`case "${command}":`);
	});
});

describe("createMacInput", () => {
	it("sends one line per action", async () => {
		const child = fakeHelperProcess();
		const input = createMacInput(
			() => startLineHelper({ name: "test", spawn: () => child }),
			async () => undefined,
		);
		await input.button("left", "down");
		await input.glide([{ x: 5, y: 6 }], 16);
		await input.button("left", "up");
		await input.button("right", "click");
		await input.scroll(0, 3);
		await input.type("日 🎬\n");
		await input.type("");
		await input.keys({ modifiers: ["super"], key: "a" });
		await input.focus(window("window:77:0"));
		expect(child.lines).toEqual([
			"button left down 1",
			"move 16 5,6",
			"button left up 1",
			"button right click 1",
			"scroll 0 3",
			...["日", " ", "🎬", "\n"].map(
				(letter) => `type ${Buffer.from(letter).toString("base64")}`,
			),
			"keys super char:a",
			"focus 77",
		]);
		input.close?.();
	});

	it("starts a new helper after a missing permission, so granting it takes effect", async () => {
		const refusing = fakeHelperProcess(() => "err macOS needs Accessibility permission");
		const children = [refusing, fakeHelperProcess()];
		const start = vi.fn(() =>
			startLineHelper({ name: "test", spawn: () => children.shift() as typeof refusing }),
		);
		const input = createMacInput(start);
		await expect(input.scroll(0, 1)).rejects.toThrow("Accessibility");
		await expect(input.scroll(0, 1)).resolves.toBeUndefined();
		expect(start).toHaveBeenCalledTimes(2);
	});
});
