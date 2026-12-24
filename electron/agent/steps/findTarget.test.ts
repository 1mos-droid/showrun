import { describe, expect, it, vi } from "vitest";
import { boxOf, type Drawn, ICON, paint, readDrawn } from "./drawnScreen";
import { type FindOptions, findTarget, placesOf, type ScreenNow, type Target } from "./findTarget";
import { edgesOf, lookOf } from "./looks";

/** The target of a click on this label or icon, as the last take showed it. */
function clicked(before: Drawn, what: string, nearText?: string): Target {
	const picture = paint(before);
	const edges = edgesOf(picture);
	const label = before.labels?.find(({ text }) => text === what);
	const icon = before.icons?.find(({ name }) => name === what);
	const box = label && boxOf(label);
	const at = box
		? { x: box.x + 10, y: box.y + 6 }
		: { x: (icon?.x ?? 0) + ICON / 2, y: (icon?.y ?? 0) + ICON / 2 };
	const look = lookOf(edges, at, box);
	const beside = before.labels?.find(({ text }) => text === nearText);
	const near = beside && { ...boxOf(beside), text: beside.text };
	const nearLook = near && lookOf(edges, near, near);
	return {
		at,
		...(label && box ? { label: label.text, box } : {}),
		...(near ? { near } : {}),
		looks: look ? [look] : [],
		...(nearLook ? { nearLook } : {}),
		size: { width: picture.width, height: picture.height },
	};
}

function screen(now: Drawn): ScreenNow & { read: ReturnType<typeof vi.fn> } {
	return { edges: edgesOf(paint(now)), read: vi.fn(async (part) => readDrawn(now, part)) };
}

const find = (target: Target, now: Drawn, options?: FindOptions) =>
	findTarget(target, screen(now), options);

const toolbar: Drawn = {
	labels: [
		{ text: "Projects", x: 20, y: 20 },
		{ text: "Import", x: 420, y: 20 },
		{ text: "New project", x: 500, y: 20 },
	],
	icons: [{ name: "bell", x: 380, y: 18 }],
};
const names = ["Website launch", "Quarterly report", "Mobile app"];
const list = (rows: string[]): Drawn => ({
	labels: rows.flatMap((text, index) => [
		{ text, x: 40, y: 80 + index * 50 },
		{ text: "Open", x: 480, y: 80 + index * 50 },
	]),
	icons: rows.map((_, index) => ({ name: "bin", x: 560, y: 78 + index * 50 })),
});

describe("finding a target again", () => {
	it("needs no reading when nothing moved, in a light or a dark theme", async () => {
		const target = clicked(toolbar, "New project");
		for (const dark of [false, true]) {
			const now = screen({ ...toolbar, dark });
			expect(await findTarget(target, now)).toMatchObject({ at: target.at, how: "look" });
			expect(now.read).not.toHaveBeenCalled();
		}
	});

	it("follows a label to its new place", async () => {
		const moved = { ...toolbar, labels: [{ text: "New project", x: 30, y: 340 }] };
		expect(await find(clicked(toolbar, "New project"), moved)).toMatchObject({
			at: { x: 40, y: 346 },
			how: "label",
			label: "New project",
			box: boxOf(moved.labels[0]),
		});
	});

	it("asks when a label has another name, unless the app has another language", async () => {
		const target = clicked(toolbar, "New project");
		const renamed = {
			...toolbar,
			labels: [
				{ text: "Projects", x: 20, y: 20 },
				{ text: "Add project", x: 500, y: 20 },
			],
		};
		expect(await find(target, renamed)).toBeNull();
		expect(await find(target, renamed, { newLabels: true })).toMatchObject({
			at: target.at,
			how: "place",
			label: "Add project",
		});
	});

	it("finds the right row after a list was sorted another way", async () => {
		const before = list(names);
		const open = clicked(before, "Open", names[0]);
		const bin = clicked(before, "bin", names[0]);
		const sorted = list([names[1], names[2], names[0]]);
		expect(await find(open, sorted)).toMatchObject({
			at: { y: open.at?.y && open.at.y + 100 },
		});
		expect(await find(bin, sorted)).toMatchObject({
			at: { x: bin.at?.x, y: bin.at?.y && bin.at.y + 100 },
			how: "look",
		});
	});

	it("never takes another row when its own is gone", async () => {
		const bin = clicked(list(names), "bin", names[0]);
		expect(await find(bin, list(["Pricing page", names[1], names[2]]))).toBeNull();
	});

	it("finds an icon that moved by how it looked", async () => {
		const target = clicked(toolbar, "bell");
		const now = { ...toolbar, icons: [{ name: "bell", x: 333, y: 301 }], dark: true };
		expect(await find(target, now)).toMatchObject({ at: { x: 342, y: 310 }, how: "look" });
		expect(
			await find(target, { ...toolbar, icons: [{ name: "gear", x: 380, y: 18 }] }),
		).toBeNull();
	});

	it("takes an empty spot as it was", async () => {
		const target = { ...clicked(toolbar, "bell"), at: { x: 200, y: 300 }, looks: [] };
		expect(await find(target, toolbar)).toEqual({ at: { x: 200, y: 300 }, how: "place" });
	});

	it("keeps the distance to the closest side in a window of another size", async () => {
		const wide = { width: 900, height: 700 };
		const places = placesOf({ x: 600, y: 20 }, { width: 640, height: 400 }, wide);
		expect(places[0]).toEqual({ x: 860, y: 20 });
		const now = {
			labels: toolbar.labels?.map((label) =>
				label.x > 300 ? { ...label, x: label.x + 260 } : label,
			),
			...wide,
		};
		const target = clicked(toolbar, "New project");
		const found = await findTarget(target, screen(now));
		expect(found).toMatchObject({ at: { x: 770, y: 26 }, how: "look" });
	});

	it("finds a label that was only written down", async () => {
		expect(await find({ label: "Import", looks: [] }, toolbar)).toMatchObject({
			at: { x: 447, y: 27 },
			how: "label",
		});
		expect(await find({ label: "Export", looks: [] }, toolbar)).toBeNull();
	});

	it("finds the row that was only written down, and remembers where its name is", async () => {
		const target = { label: "Open", nearText: names[1], looks: [] };
		expect(await find(target, list(names))).toMatchObject({
			at: { y: 137 },
			near: { text: names[1], x: 40 },
		});
		// Without that row there is nothing to be sure about.
		expect(await find({ ...target, nearText: "Budget" }, list(names))).toBeNull();
	});
});
