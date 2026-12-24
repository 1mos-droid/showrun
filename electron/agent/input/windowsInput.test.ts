import { describe, expect, it, vi } from "vitest";
import { startLineHelper } from "./lineHelper";
import { fakeHelperProcess } from "./lineHelper.fixture";
import {
	createWindowsInput,
	WINDOWS_INPUT_SCRIPT,
	windowsHandle,
	windowsKeysCommand,
} from "./windowsInput";

describe("Windows key chords", () => {
	it("maps keys to virtual-key codes", () => {
		expect(windowsKeysCommand({ modifiers: ["ctrl", "shift"], key: "t" })).toBe(
			"keys 17,16 84 0",
		);
		expect(windowsKeysCommand({ modifiers: [], key: "enter" })).toBe("keys - 13 0");
		expect(windowsKeysCommand({ modifiers: ["super"], key: "e" })).toBe("keys 91 69 0");
		expect(windowsKeysCommand({ modifiers: ["alt"], key: "f4" })).toBe("keys 18 115 0");
		// Plus is shift and the = key, or a lone "+" would type "=".
		expect(windowsKeysCommand({ modifiers: ["ctrl"], key: "+" })).toBe("keys 17,16 187 0");
		expect(windowsKeysCommand({ modifiers: [], key: "+" })).toBe("keys 16 187 0");
		expect(windowsKeysCommand({ modifiers: [], key: "=" })).toBe("keys - 187 0");
	});

	it("marks the keys Windows would read as the number pad", () => {
		expect(windowsKeysCommand({ modifiers: [], key: "delete" })).toBe("keys - 46 1");
		expect(windowsKeysCommand({ modifiers: ["shift"], key: "end" })).toBe("keys 16 35 1");
	});

	it("refuses keys it has no code for", () => {
		expect(() => windowsKeysCommand({ modifiers: [], key: "é" })).toThrow();
	});

	it("reads the window handle from a source id", () => {
		expect(windowsHandle("window:132456:0")).toBe("132456");
		expect(() => windowsHandle("screen:1:0")).toThrow();
	});
});

describe("Windows input helper", () => {
	it("is one script with no outside programs", () => {
		expect(WINDOWS_INPUT_SCRIPT).toContain("SendInput");
		expect(WINDOWS_INPUT_SCRIPT).toContain("SetProcessDpiAwarenessContext");
		// A bare tap of Alt would open the menu of the window in front.
		expect(WINDOWS_INPUT_SCRIPT).toContain("Key(0x12, 0, 0), Key(0xE8, 0, 0)");
		// -EncodedCommand has to fit on a Windows command line.
		expect(Buffer.from(WINDOWS_INPUT_SCRIPT, "utf16le").toString("base64").length).toBeLessThan(
			30_000,
		);
	});

	it("sends one line per action and waits for each answer", async () => {
		const child = fakeHelperProcess();
		const sleep = vi.fn(async () => undefined);
		const input = createWindowsInput({
			toNative: ({ x, y }) => ({ x: x * 1.25, y: y * 1.25 }),
			helper: () => startLineHelper({ name: "helper", spawn: () => child }),
			sleep,
		});
		await input.glide(
			[
				{ x: 8, y: 8 },
				{ x: 80, y: 40 },
			],
			16,
		);
		await input.button("left", "click", 2);
		await input.button("right", "down");
		await input.scroll(0, -3);
		await input.type("Hi\r\n!");
		await input.keys({ modifiers: ["ctrl"], key: "s" });
		await input.focus({
			address: "window:4242:0",
			appClass: "",
			title: "Notes",
			monitor: "",
			workspace: "",
			focused: false,
		});
		expect(child.lines).toEqual([
			"move 10 10",
			"move 100 50",
			"button 2 4 click 2",
			"button 8 16 down 1",
			"wheel 0 -3",
			...["H", "i", "\n", "!"].map(
				(letter) => `text ${Buffer.from(letter).toString("base64")}`,
			),
			"keys 17 83 0",
			"focus 4242",
		]);
		expect(sleep.mock.calls).toEqual([[16], [60], [60], [60]]);
		input.close?.();
	});
});
