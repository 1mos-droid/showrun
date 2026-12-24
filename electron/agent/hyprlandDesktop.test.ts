import { describe, expect, it } from "vitest";
import {
	chordToWtypeArgs,
	glidePath,
	globalToImage,
	imageToGlobal,
	MAX_SCREENSHOT_EDGE,
	parseHyprlandClientBounds,
	parseHyprlandMonitors,
	typeTextTimeoutMs,
	ydotoolButton,
} from "./hyprlandDesktop";

const monitor = (fields: Record<string, unknown>) =>
	JSON.stringify([
		{
			name: "eDP-1",
			focused: true,
			x: 0,
			y: 0,
			width: 1366,
			height: 768,
			scale: 1,
			transform: 0,
			...fields,
		},
	]);

describe("parseHyprlandMonitors", () => {
	it("keeps small monitors at full resolution", () => {
		expect(parseHyprlandMonitors(monitor({}))).toEqual([
			{ name: "eDP-1", focused: true, x: 0, y: 0, width: 1366, height: 768, imageScale: 1 },
		]);
	});

	it("uses logical size for scaled and rotated outputs", () => {
		const [scaled] = parseHyprlandMonitors(monitor({ width: 2880, height: 1800, scale: 2 }));
		expect(scaled).toMatchObject({ width: 1440, height: 900, imageScale: 1 });
		const [rotated] = parseHyprlandMonitors(
			monitor({ width: 1920, height: 1080, transform: 1 }),
		);
		expect(rotated).toMatchObject({ width: 1080, height: 1920 });
		expect(rotated.imageScale).toBeCloseTo(MAX_SCREENSHOT_EDGE / 1920);
	});

	it("skips malformed entries", () => {
		expect(parseHyprlandMonitors("not json")).toEqual([]);
		expect(parseHyprlandMonitors(monitor({ scale: 0 }))).toEqual([]);
		expect(parseHyprlandMonitors(monitor({ name: 3 }))).toEqual([]);
	});
});

describe("parseHyprlandClientBounds", () => {
	it("tells where a window is", () => {
		const clients = JSON.stringify([
			{ address: "0x1", at: [0, 0], size: [100, 50] },
			{ address: "0x2", at: [-1200, 40], size: [900, 600] },
			{ address: "0x3", at: [5, 5], size: [0, 0] },
			{ address: "0x4" },
		]);
		expect(parseHyprlandClientBounds(clients, "0x2")).toEqual({
			x: -1200,
			y: 40,
			width: 900,
			height: 600,
		});
		for (const address of ["0x3", "0x4", "0x5"])
			expect(parseHyprlandClientBounds(clients, address)).toBeNull();
		expect(parseHyprlandClientBounds("unknown request", "0x1")).toBeNull();
	});
});

describe("coordinate mapping", () => {
	it("round-trips screenshot pixels through global layout coordinates", () => {
		const [right] = parseHyprlandMonitors(
			monitor({ name: "DP-1", x: 1366, y: 0, width: 3840, height: 2160 }),
		);
		const global = imageToGlobal(right, { x: 784, y: 441 });
		expect(global).toEqual({ x: 1366 + 1920, y: 1080 });
		expect(globalToImage(right, global)).toEqual({ x: 784, y: 441 });
	});
});

describe("glidePath", () => {
	it("ends exactly at the target and never overshoots", () => {
		const path = glidePath({ x: 0, y: 0 }, { x: 500, y: -200 });
		expect(path.at(-1)).toEqual({ x: 500, y: -200 });
		expect(path.length).toBeGreaterThan(5);
		for (const point of path) {
			expect(point.x).toBeGreaterThanOrEqual(0);
			expect(point.x).toBeLessThanOrEqual(500);
		}
	});

	it("moves at least once when already at the target", () => {
		expect(glidePath({ x: 5, y: 5 }, { x: 5, y: 5 }).at(-1)).toEqual({ x: 5, y: 5 });
	});
});

describe("chordToWtypeArgs", () => {
	it("presses and releases modifiers around the key", () => {
		expect(chordToWtypeArgs("ctrl+shift+t")).toEqual([
			"-M",
			"ctrl",
			"-M",
			"shift",
			"-k",
			"t",
			"-m",
			"shift",
			"-m",
			"ctrl",
		]);
	});

	it("translates common key names", () => {
		expect(chordToWtypeArgs("enter")).toEqual(["-k", "Return"]);
		expect(chordToWtypeArgs("Super+PageDown")).toEqual([
			"-M",
			"logo",
			"-k",
			"Page_Down",
			"-m",
			"logo",
		]);
		expect(chordToWtypeArgs("f5")).toEqual(["-k", "F5"]);
		// wtype needs keysym names for punctuation, and "ctrl++" is ctrl and plus.
		expect(chordToWtypeArgs("ctrl++")).toEqual(["-M", "ctrl", "-k", "plus", "-m", "ctrl"]);
		expect(chordToWtypeArgs("ctrl+-")).toEqual(["-M", "ctrl", "-k", "minus", "-m", "ctrl"]);
		expect(chordToWtypeArgs("ctrl+/")).toContain("slash");
		expect(chordToWtypeArgs("ctrl+[")).toContain("bracketleft");
		expect(chordToWtypeArgs(".")).toEqual(["-k", "period"]);
		expect(chordToWtypeArgs("+")).toEqual(["-k", "plus"]);
	});

	it("rejects unknown modifiers and malformed keys", () => {
		expect(() => chordToWtypeArgs("hyper+a")).toThrow(/modifier/);
		expect(() => chordToWtypeArgs("ctrl+no such")).toThrow(/key/);
		expect(() => chordToWtypeArgs("")).toThrow();
	});
});

describe("typeTextTimeoutMs", () => {
	it("leaves time for every keystroke of long text", () => {
		const text = "x".repeat(10_000);
		// wtype waits 12 ms between keys; the old fixed 5 s limit cut text off near 400 characters.
		expect(typeTextTimeoutMs(text)).toBeGreaterThan(10_000 * 12);
		expect(typeTextTimeoutMs("hi")).toBeGreaterThanOrEqual(5000);
	});

	it("counts characters, not UTF-16 units", () => {
		expect(typeTextTimeoutMs("😀😀")).toBe(typeTextTimeoutMs("ab"));
	});
});

describe("ydotoolButton", () => {
	it("encodes press and release bits", () => {
		expect(ydotoolButton("left", "click")).toBe("0xC0");
		expect(ydotoolButton("right", "click")).toBe("0xC1");
		expect(ydotoolButton("left", "down")).toBe("0x40");
		expect(ydotoolButton("left", "up")).toBe("0x80");
	});
});
