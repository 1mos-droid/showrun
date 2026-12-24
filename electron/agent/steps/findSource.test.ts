import { describe, expect, it } from "vitest";
import type { AgentStepsTarget } from "../../../src/shared/agentSteps";
import type { DesktopWindow, Monitor } from "../hyprlandDesktop";
import { findSources, giveSize, guessSize, placeOfChoice } from "./findSource";

const monitor = (name: string, more: Partial<Monitor> = {}): Monitor => ({
	name,
	id: 1,
	focused: false,
	x: 0,
	y: 0,
	width: 1920,
	height: 1080,
	imageScale: 1,
	...more,
});
const laptop = monitor("Laptop", { width: 1440, height: 900, imageScale: 2 });
const office = monitor("Office", { x: 1440, focused: true });
const window = (address: string, title: string, more: Partial<DesktopWindow> = {}) => ({
	address,
	title,
	appClass: "",
	monitor: "",
	workspace: "",
	focused: false,
	...more,
});
const desktop = {
	monitors: async () => [laptop, office],
	windows: async () => [
		window("1", "Showrun", { own: true }),
		window("2", "Notes", { appClass: "notes" }),
		window("3", "Taskbook 2", { appClass: "taskbook" }),
	],
};
const match = async (target?: AgentStepsTarget, video?: { width: number; height: number }) =>
	(await findSources(desktop, target, video)).match;

describe("what to record again", () => {
	it("is the same screen, else one of the same size, else the one in use", async () => {
		expect(await match({ kind: "screen", name: "Laptop" })).toEqual({ screen: "Laptop" });
		const size = { width: 1440, height: 900 };
		expect(await match({ kind: "screen", name: "Gone", size })).toEqual({ screen: "Laptop" });
		expect(await match({ kind: "screen", name: "Gone" })).toEqual({ screen: "Office" });
	});

	it("keeps the part of the screen, as far as it fits", async () => {
		const area = { x: 1000, y: 100, width: 600, height: 400 };
		expect(await match({ kind: "screen", name: "Office", area })).toEqual({
			screen: "Office",
			area,
		});
		expect(await match({ kind: "screen", name: "Laptop", area })).toEqual({
			screen: "Laptop",
			area: { ...area, x: 840 },
		});
	});

	it("is the app's window, also with another title", async () => {
		const target = { kind: "window", title: "Taskbook", app: "taskbook" } as const;
		expect(await match(target)).toEqual({ window: "3" });
		expect(await match({ kind: "window", title: "Mail" })).toBeUndefined();
	});

	it("never offers Showrun's own windows", async () => {
		const { windows, screens } = await findSources(desktop);
		expect(windows.map(({ title }) => title)).toEqual(["Notes", "Taskbook 2"]);
		expect(screens).toEqual([
			{ name: "Laptop", focused: false },
			{ name: "Office", focused: true },
		]);
	});

	it("goes by the size of a video that doesn't say what it shows", async () => {
		expect(await match(undefined, { width: 2880, height: 1800 })).toEqual({ screen: "Laptop" });
		expect(await match(undefined, { width: 1920, height: 1080 })).toEqual({ screen: "Office" });
		expect(await match(undefined, { width: 800, height: 600 })).toBeUndefined();
	});

	it("leaves the choice to a system that asks for itself", async () => {
		const area = { x: 0, y: 0, width: 600, height: 400 };
		const sources = await findSources(
			{ ...desktop, sourcePicker: "system" },
			{ kind: "screen", name: "Laptop", area },
		);
		expect(sources).toMatchObject({ bySystem: true, match: { screen: "Laptop" } });
		expect(sources.match).not.toHaveProperty("area");
	});

	it("knows where that is on the desktop", async () => {
		const places = {
			monitor: async () => office,
			windowBounds: async (address: string) =>
				address === "2" ? { x: 5, y: 6, width: 70, height: 80 } : null,
		};
		const area = { x: 100, y: 50, width: 600, height: 400 };
		expect(await placeOfChoice(places, { screen: "Office", area })).toEqual({
			...area,
			x: 1540,
		});
		expect(await placeOfChoice(places, { window: "2" })).toMatchObject({ x: 5, width: 70 });
		expect(await placeOfChoice(places, { window: "3" })).toBeNull();
		expect(await placeOfChoice({ monitor: places.monitor }, { window: "2" })).toBeNull();
	});

	it("gives a window its old size back, if it lets itself be resized", async () => {
		const sizes: unknown[] = [];
		const places = {
			windowBounds: async () => ({ x: 0, y: 0, width: 800, height: 600 }),
			resizeWindow: async (_: string, size: unknown) => {
				sizes.push(size);
			},
		};
		await giveSize(places, "2", { width: 801, height: 600 });
		expect(sizes).toEqual([]);
		await giveSize(places, "2", { width: 1024.4, height: 768 });
		expect(sizes).toEqual([{ width: 1024, height: 768 }]);
		await giveSize({ windowBounds: places.windowBounds }, "2", { width: 1024, height: 768 });
	});

	it("works out how large an old recording was", () => {
		const monitors = [laptop, office];
		const place = { x: 100, y: 100, width: 720, height: 450 };
		expect(guessSize({ width: 1440, height: 900 }, place, monitors)).toEqual({
			width: 720,
			height: 450,
		});
		// The window has another shape now, on the laptop with its fine pixels.
		expect(guessSize({ width: 1000, height: 1000 }, place, monitors)).toEqual({
			width: 500,
			height: 500,
		});
	});
});
