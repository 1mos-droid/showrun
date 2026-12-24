import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { findProgram } from "../desktopControl";
import {
	createX11Input,
	parseMouseLocation,
	x11WindowId,
	xdotoolEnv,
	xdotoolGlideArgs,
	xdotoolKey,
	xdotoolScrollArgs,
	xdotoolTypeSteps,
} from "./x11Input";

describe("xdotool commands", () => {
	it("names keys the way X does", () => {
		expect(xdotoolKey({ modifiers: ["ctrl", "shift"], key: "t" })).toBe("ctrl+shift+t");
		expect(xdotoolKey({ modifiers: [], key: "enter" })).toBe("Return");
		expect(xdotoolKey({ modifiers: ["super"], key: "pagedown" })).toBe("super+Next");
		expect(xdotoolKey({ modifiers: ["ctrl"], key: "+" })).toBe("ctrl+plus");
		expect(xdotoolKey({ modifiers: ["alt"], key: "f4" })).toBe("alt+F4");
		expect(() => xdotoolKey({ modifiers: [], key: "é" })).toThrow();
	});

	it("chains a whole glide into one run", () => {
		expect(
			xdotoolGlideArgs(
				[
					{ x: 1, y: 2 },
					{ x: 3.4, y: 4.6 },
				],
				16,
			),
		).toEqual(["mousemove", "--", "1", "2", "sleep", "0.016", "mousemove", "--", "3", "5"]);
	});

	it("scrolls with the wheel buttons", () => {
		expect(xdotoolScrollArgs(0, 3)).toEqual(["click", "--repeat", "3", "5"]);
		expect(xdotoolScrollArgs(-2, -1)).toEqual([
			"click",
			"--repeat",
			"1",
			"4",
			"click",
			"--repeat",
			"2",
			"6",
		]);
		expect(xdotoolScrollArgs(0, 0)).toEqual([]);
	});

	it("holds Shift for accented capitals, which X would otherwise type in lower case", () => {
		expect(xdotoolTypeSteps("Hello")).toEqual([["type", "--delay", "120", "--", "Hello"]]);
		expect(xdotoolTypeSteps("Café Über É")).toEqual([
			["type", "--delay", "120", "--", "Café "],
			["key", "--", "shift+U00dc"],
			["type", "--delay", "120", "--", "ber "],
			["key", "--", "shift+U00c9"],
		]);
		expect(xdotoolTypeSteps("3 × 4 ПРИВЕТ")).toHaveLength(1);
		expect(xdotoolTypeSteps("")).toEqual([]);
	});

	it("types in UTF-8 even where the session has no such language set", () => {
		expect(xdotoolEnv({ DISPLAY: ":5" })).toEqual({ DISPLAY: ":5", LC_ALL: "C.UTF-8" });
		expect(xdotoolEnv({ LC_ALL: "C", LANG: "de_DE.UTF-8" }).LC_ALL).toBe("C.UTF-8");
		const german = { LANG: "de_DE.utf8" };
		expect(xdotoolEnv(german)).toBe(german);
	});

	it("reads the window id from a source id", () => {
		expect(x11WindowId("window:69206023:0")).toBe("69206023");
		expect(() => x11WindowId("screen:0:0")).toThrow();
	});

	it("asks X where the pointer is, since Electron only knows what its windows saw", async () => {
		expect(parseMouseLocation("X=281\nY=211\nSCREEN=0\nWINDOW=543\n")).toEqual({
			x: 281,
			y: 211,
		});
		expect(() => parseMouseLocation("")).toThrow();
		const input = createX11Input({
			toNative: (point) => point,
			fromNative: ({ x, y }) => ({ x: x / 2, y: y / 2 }),
			exec: async () => "X=100\nY=60\n",
		});
		expect(await input.cursor?.()).toEqual({ x: 50, y: 30 });
	});

	it("converts points and passes text after --", async () => {
		const exec = vi.fn(async () => undefined);
		const input = createX11Input({
			toNative: ({ x, y }) => ({ x: x * 2, y: y * 2 }),
			exec,
		});
		await input.glide([{ x: 10, y: 20 }], 16);
		await input.button("right", "click", 2);
		await input.button("left", "down");
		await input.type("-rf /");
		expect(exec.mock.calls).toEqual([
			[["mousemove", "--", "20", "40"]],
			[["click", "--repeat", "2", "--delay", "60", "3"]],
			[["mousedown", "1"]],
			[["type", "--delay", "120", "--", "-rf /"]],
		]);
	});
});

// Runs only with a real X server, such as
// `xvfb-run -a -s "-screen 0 1280x800x24 -noreset" npx vitest run electron/agent/input`.
// Without -noreset, Xvfb resets the pointer each time the last client leaves.
const realX = Boolean(process.env.DISPLAY) && findProgram("xdotool");
describe.runIf(realX)("on a real X server", () => {
	const location = () => {
		const out = execFileSync("xdotool", ["getmouselocation", "--shell"], { encoding: "utf8" });
		return {
			x: Number(out.match(/X=(\d+)/)?.[1]),
			y: Number(out.match(/Y=(\d+)/)?.[1]),
		};
	};

	it("moves the pointer, clicks, scrolls and presses keys", async () => {
		const input = createX11Input({ toNative: (point) => point });
		await input.glide(
			[
				{ x: 50, y: 60 },
				{ x: 200, y: 150 },
				{ x: 321, y: 123 },
			],
			5,
		);
		expect(location()).toEqual({ x: 321, y: 123 });
		await input.button("left", "click", 2);
		await input.button("left", "down");
		await input.glide([{ x: 400, y: 300 }], 5);
		await input.button("left", "up");
		expect(location()).toEqual({ x: 400, y: 300 });
		expect(await input.cursor?.()).toEqual({ x: 400, y: 300 });
		await input.scroll(1, -2);
		await input.keys({ modifiers: ["shift"], key: "tab" });
		await input.type("hello");
	});
});
