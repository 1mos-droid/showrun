import { describe, expect, it, vi } from "vitest";
import type { AgentStep, PlannedStep } from "../../../src/shared/agentSteps";
import type { Monitor } from "../hyprlandDesktop";
import { boxOf, type Drawn, ICON, paint } from "./drawnScreen";
import { findTarget } from "./findTarget";
import { changedTiles, edgesOf, resize, sameScreen } from "./looks";
import { readOldTake } from "./oldTake";
import { isUnchanged, lookAtScreen, monitorOf } from "./screenNow";

const size = { width: 640, height: 400 };
const button = { text: "New project", x: 500, y: 20 };
const app: Drawn = {
	labels: [{ text: "Projects", x: 20, y: 20 }, button],
	icons: [
		{ name: "bell", x: 380, y: 18 },
		{ name: "bin", x: 100, y: 200 },
	],
};
const share = (box: { x: number; y: number; width: number; height: number }) => ({
	x: box.x / size.width,
	y: box.y / size.height,
	width: box.width / size.width,
	height: box.height / size.height,
});
const point = (x: number, y: number) => ({ cx: x / size.width, cy: y / size.height });

/** What the video shows from each of these times on. */
async function* shown(video: [fromMs: number, Drawn][], timesMs: number[]) {
	for (const ms of timesMs) {
		const now = [...video].reverse().find(([from]) => from <= ms) ?? video[0];
		// Videos of high-density screens have more pixels than the desktop has points.
		yield resize(paint(now[1]), { width: 960, height: 600 });
	}
}

const read = (steps: AgentStep[], video: [number, Drawn][], plan: PlannedStep[] = steps) =>
	readOldTake({ steps, durationMs: 5000 }, plan, {
		pictures: (timesMs) => shown(video, timesMs),
		size,
	});

describe("the last take", () => {
	it("remembers what each step was on, and how the screen looked", async () => {
		const box = boxOf(button);
		const steps: AgentStep[] = [
			{ id: "a", action: "chapter", startMs: 0, endMs: 0, note: "Start" },
			{
				id: "b",
				action: "click",
				startMs: 1000,
				endMs: 1500,
				pressMs: 1400,
				at: point(540, 27),
				label: button.text,
				box: share(box),
			},
			{ id: "c", action: "type", startMs: 2000, endMs: 2500, text: "Website" },
			{
				id: "d",
				action: "drag",
				startMs: 3000,
				endMs: 3900,
				pressMs: 3300,
				at: point(100 + ICON / 2, 200 + ICON / 2),
				to: point(380 + ICON / 2, 18 + ICON / 2),
			},
		];
		const dialog = { labels: [{ text: "Name", x: 200, y: 100 }], dark: true };
		const video: [number, Drawn][] = [
			[0, app],
			[1420, dialog],
			[2600, app],
		];
		const old = await read(steps, video);
		expect([...old.steps.keys()]).toEqual(["b", "c", "d"]);
		const target = old.steps.get("b")?.target;
		expect(target).toMatchObject({ label: "New project", size });
		expect(target?.box?.x).toBeCloseTo(box.x);
		// The typing began in the dialog, which had opened after the click.
		const now = await read([steps[2]], [[0, dialog]]);
		const [typing, same] = [old.steps.get("c")?.screen, now.last];
		if (!typing || !same || !old.last || !target) throw new Error("Nothing was read");
		expect(sameScreen(typing, same)).toBe(1);
		expect(changedTiles(typing, old.last)?.length).toBeGreaterThan(20);

		// The next take is meant to click something else there.
		const renamed = { ...steps[1], label: "Add project" };
		const other = await read(steps, video, [renamed, ...steps.slice(2)]);
		expect(other.steps.get("b")?.target).toMatchObject({ label: "Add project", looks: [] });

		const moved = { ...app, icons: [{ name: "bell", x: 40, y: 300 }] };
		const screen = { edges: edgesOf(paint(moved)), read: async () => [] };
		expect(await findTarget(target, screen)).toMatchObject({ how: "look" });
		const end = old.steps.get("d")?.to;
		expect(end && (await findTarget(end, screen))?.at.x).toBeCloseTo(40 + ICON / 2, 0);
	});

	it("knows what someone pointed at in one of its pictures", async () => {
		const click: AgentStep = {
			id: "a",
			action: "click",
			startMs: 1000,
			endMs: 1500,
			pressMs: 1400,
			at: point(540, 27),
			label: button.text,
			box: share(boxOf(button)),
		};
		const at = point(380 + ICON / 2, 18 + ICON / 2);
		const later = { ...app, icons: [{ name: "gear", x: 380, y: 18 }] };
		const plan: PlannedStep[] = [
			// Another icon in the picture of its own moment, one that came later, and only a name.
			{ id: "a", action: "click", at, seenMs: 1380 },
			{ id: "new", action: "click", at, seenMs: 3000 },
			{ id: "named", action: "click", label: "Projects" },
		];
		const video: [number, Drawn][] = [
			[0, app],
			[2000, later],
		];
		const old = await read([click], video, plan);
		expect([...old.steps.keys()]).toEqual(["a", "new", "named"]);
		expect(old.steps.get("named")).toEqual({ target: { label: "Projects", looks: [], size } });
		// Only this take's own steps tell how the app reacted.
		expect([...old.steps.values()].map(({ screen }) => screen !== undefined)).toEqual([
			true,
			false,
			false,
		]);
		const where = async (id: string, icons: Drawn["icons"]) => {
			const target = old.steps.get(id)?.target;
			const screen = { edges: edgesOf(paint({ ...app, icons })), read: async () => [] };
			return target && (await findTarget(target, screen));
		};
		const icons = [
			{ name: "bell", x: 40, y: 300 },
			{ name: "gear", x: 200, y: 340 },
		];
		expect((await where("a", icons))?.at.x).toBeCloseTo(40 + ICON / 2, 0);
		expect((await where("new", icons))?.at.x).toBeCloseTo(200 + ICON / 2, 0);
	});

	it("knows a menu that only opened under the pointer", async () => {
		const at = point(309, 209);
		const click: AgentStep = {
			id: "a",
			action: "click",
			startMs: 1000,
			endMs: 1500,
			pressMs: 1450,
			at,
		};
		const open: Drawn = { icons: [{ name: "menu item", x: 300, y: 200 }] };
		const covered: Drawn = { icons: [{ name: "something else", x: 300, y: 200 }] };
		const looks = async (video: [number, Drawn][]) =>
			(await read([click], video)).steps.get("a")?.target?.looks.length;
		expect(
			await looks([
				[0, covered],
				[1200, open],
			]),
		).toBe(1);
		expect(await looks([[0, open]])).toBe(2);
	});
});

describe("the screen now", () => {
	const monitor = (name: string, x: number, width: number): Monitor => ({
		name,
		id: x,
		focused: false,
		x,
		y: 0,
		width,
		height: 400,
		imageScale: 1,
	});

	it("shows the recorded part of the right monitor", async () => {
		const monitors = [monitor("left", 0, 800), monitor("right", 800, 640)];
		const screenshot = vi.fn(async () => Buffer.from("a picture"));
		const seen = await lookAtScreen(
			{
				desktop: { monitors: async () => monitors, screenshot },
				ocr: async () => "",
				decode: async () => paint(app),
			},
			{ x: 1280.4, y: 10, width: 200, height: 100 },
		);
		expect(screenshot).toHaveBeenCalledWith(
			monitors[1],
			expect.objectContaining({ scale: 1, format: "jpeg" }),
		);
		// Only the part that is on the screen, in whole points.
		expect(seen.area).toEqual({ x: 1280, y: 10, width: 160, height: 100 });
		expect(seen.picture.luma).toHaveLength(160 * 100);
		expect(() => monitorOf(monitors, { x: 0, y: 900, width: 50, height: 50 })).toThrow(
			"isn't on any screen",
		);
	});

	it("doesn't mind a blinking caret", () => {
		const before = paint(app);
		const caret = { ...before, luma: before.luma.slice() };
		for (let y = 60; y < 80; y++) caret.luma.fill(30, y * 640 + 100, y * 640 + 102);
		expect(isUnchanged(before, caret)).toBe(true);
		expect(isUnchanged(before, paint({ ...app, icons: [] }))).toBe(false);
	});
});
