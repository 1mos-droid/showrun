import { describe, expect, it } from "vitest";
import { boxOf, ICON, paint } from "./drawnScreen";
import { edgesOf, findLook, lookOf, matchAt, overviewOf, resize, sameScreen } from "./looks";

const edges = (drawn: Parameters<typeof paint>[0]) => edgesOf(paint(drawn));

describe("looks", () => {
	const button = { text: "Invoice 1041", x: 200, y: 100 };

	it("recognises a label in a dark theme, but not with one other digit", () => {
		const look = lookOf(edges({ labels: [button] }), { x: 230, y: 107 }, boxOf(button));
		if (!look) throw new Error("No look");
		const { x, y } = look.box;
		const dark = matchAt(look, edges({ labels: [button], dark: true }), x, y);
		expect(dark.score).toBeGreaterThan(0.98);
		expect(dark.weakest).toBeGreaterThan(0.9);
		expect(dark).toMatchObject({ x, y });
		const other = { ...button, text: "Invoice 1042" };
		const wrong = matchAt(look, edges({ labels: [other] }), x, y);
		expect(wrong.score).toBeGreaterThan(0.8);
		expect(wrong.weakest).toBeLessThan(0.5);
		const longer = { ...button, text: "Invoice 10415" };
		expect(matchAt(look, edges({ labels: [longer] }), x, y).weakest).toBeLessThan(0.5);
	});

	it("finds an icon wherever it went, however it lies on the grid", async () => {
		const names = ["bin", "pen", "bell", "gear", "star", "cloud"];
		const icons = names.map((name, index) => ({ name, x: 60 + index * 44, y: 40 }));
		const before = edges({ icons });
		for (const [index, { x, y }] of icons.entries()) {
			const look = lookOf(before, { x: x + ICON / 2, y: y + ICON / 2 });
			if (!look) throw new Error("No look");
			const by = { x: 131 + index, y: 203 + (index % 4) };
			const now = edges({
				icons: icons.map((icon) => ({ ...icon, x: icon.x + by.x, y: icon.y + by.y })),
				dark: true,
			});
			const [first, ...others] = await findLook(look, now, 0.85);
			expect(first).toMatchObject({ x: look.box.x + by.x, y: look.box.y + by.y });
			expect(others).toEqual([]);
		}
	});

	it("has nothing to go by on an empty spot, and takes more around a small thing", () => {
		const drawn = { icons: [{ name: "bin", x: 300, y: 200 }] };
		expect(lookOf(edges(drawn), { x: 60, y: 60 })).toBeNull();
		// The icon is 50 points away: only a larger part of the screen shows it.
		const look = lookOf(edges(drawn), { x: 359, y: 209 });
		expect(look?.wide.box.width).toBe(140);
	});

	it("compares pictures of different sharpness at the same size", () => {
		const large = paint({ labels: [button], width: 640, height: 400 });
		const half = resize(large, { width: 320, height: 200 });
		expect([half.width, half.height, half.luma.length]).toEqual([320, 200, 64_000]);
		// Each new pixel is the average of the four it covers.
		expect(half.luma[0]).toBe(250);
		const average = (large.luma[0] + large.luma[1] + large.luma[640] + large.luma[641]) / 4;
		expect(half.luma[0]).toBe(average);
		const wider = resize(half, { width: 480, height: 300 });
		const darkest = ({ luma }: typeof half) => luma.reduce((a, b) => Math.min(a, b));
		expect(wider.luma).toHaveLength(480 * 300);
		expect(darkest(wider)).toBeGreaterThanOrEqual(darkest(half));
		expect(resize(large, { width: 640, height: 400 })).toBe(large);
	});

	it("tells whether a screen looks as it did", () => {
		const labels = ["Home", "Projects", "Reports", "Settings"].map((text, index) => ({
			text,
			x: 40,
			y: 40 + index * 40,
		}));
		const rows = Array.from({ length: 6 }, (_, index) => ({
			text: `A row of a list, number ${index}`,
			x: 240,
			y: 60 + index * 40,
		}));
		const ready = overviewOf(edges({ labels: [...labels, ...rows] }));
		const look = (drawn: Parameters<typeof paint>[0]) =>
			sameScreen(ready, overviewOf(edges(drawn)));
		expect(look({ labels: [...labels, ...rows], dark: true })).toBe(1);
		// The list is still loading.
		expect(look({ labels })).toBeLessThan(0.5);
		expect(look({ labels, width: 700 })).toBeNull();
	});
});
