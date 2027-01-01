import { describe, expect, it } from "vitest";
import type { PlannedScene } from "@/shared/film";
import { USUAL_COLORS } from "../../../electron/film/filmFile";
import { findPiece, type Pixels } from "./findPiece";
import { farthestMove, type Picture } from "./painter";
import { createStage, type Props, viewOf } from "./scenes";
import { place, seen, shifted } from "./space";
import { layWords, splitWords } from "./words";

const measure = (text: string, size: number) => text.length * size * 0.5;

describe("large type", () => {
	it("knows which words have the accent", () => {
		expect(splitWords("Shoot *it all* again, don't *stop*.")).toEqual([
			{ text: "Shoot", isAccent: false },
			{ text: "it", isAccent: true },
			{ text: "all", isAccent: true },
			{ text: "again,", isAccent: false },
			{ text: "don’t", isAccent: false },
			{ text: "stop.", isAccent: true },
		]);
	});

	it("fits its place, and leaves no word alone if it can help it", () => {
		const shape = { width: 1000, height: 500, size: 200, align: "center" } as const;
		const block = layWords("One two three four", shape, measure);
		expect(block.width).toBeLessThanOrEqual(1000);
		expect(block.height).toBeLessThanOrEqual(500);
		const lines = block.words.map(({ line }) => line);
		expect(lines.filter((line) => line === lines[lines.length - 1]).length).toBeGreaterThan(1);
	});

	it("gets smaller for a word that is too long", () => {
		const shape = { width: 400, height: 500, size: 200, align: "left" } as const;
		expect(layWords("Extraordinarily", shape, measure).width).toBeLessThanOrEqual(400);
	});
});

/** A window with a button in a panel, as a recording shows it. */
function paint(rectangles: [number, number, number, number, number][]): Pixels {
	const [width, height] = [400, 300];
	const data = new Uint8ClampedArray(width * height * 4).fill(255);
	for (const [left, top, wide, high, gray] of rectangles)
		for (let y = top; y < top + high; y++)
			for (let x = left; x < left + wide; x++)
				data.fill(gray, (y * width + x) * 4, (y * width + x) * 4 + 3);
	return { data, width, height };
}

describe("finding what is around a label", () => {
	// Dark window, white panel, a field with a line around it, and a green button with an icon.
	const pixels = paint([
		[0, 0, 400, 300, 90],
		[100, 80, 200, 120, 250],
		[120, 110, 160, 30, 60],
		[122, 112, 156, 26, 250],
		[130, 120, 40, 10, 20],
		[220, 160, 60, 24, 120],
		[226, 167, 8, 10, 240],
		[240, 168, 30, 8, 255],
	]);
	const label = (x: number, y: number, width: number, height: number) => ({
		x: x / 400,
		y: y / 300,
		width: width / 400,
		height: height / 300,
	});
	const inPixels = ({ x, y, width, height }: ReturnType<typeof label>) =>
		[x * 400, y * 300, width * 400, height * 300].map(Math.round);

	it("finds the whole button, past its icon", () => {
		const [x, y, width, height] = inPixels(
			findPiece(pixels, label(240, 168, 30, 8), "button").box,
		);
		expect(Math.abs(x - 220)).toBeLessThanOrEqual(2);
		expect(Math.abs(y - 160)).toBeLessThanOrEqual(2);
		expect(Math.abs(width - 60)).toBeLessThanOrEqual(3);
		expect(Math.abs(height - 24)).toBeLessThanOrEqual(3);
	});

	it("finds the panel that a field is in", () => {
		const [x, y, width, height] = inPixels(
			findPiece(pixels, label(130, 120, 40, 10), "panel").box,
		);
		expect(Math.abs(x - 100)).toBeLessThanOrEqual(2);
		expect(Math.abs(y - 80)).toBeLessThanOrEqual(2);
		expect(Math.abs(width - 200)).toBeLessThanOrEqual(3);
		expect(Math.abs(height - 120)).toBeLessThanOrEqual(3);
	});

	it("finds a card in a pale shade, with a line around it, and how round it is", () => {
		// White on nearly white, as many apps have it, and a card whose colour changes slowly.
		const pale = paint([
			[0, 0, 400, 300, 243],
			[60, 60, 280, 120, 232],
			[62, 62, 276, 116, 253],
			[80, 80, 60, 8, 30],
			[250, 150, 40, 8, 30],
		]);
		for (let x = 62; x < 338; x++)
			for (let y = 62; y < 178; y++)
				if (pale.data[(y * 400 + x) * 4] === 253)
					pale.data.fill(253 - (x - 62) / 28, (y * 400 + x) * 4, (y * 400 + x) * 4 + 3);
		// Cut the corners.
		for (let side = 0; side < 8; side++)
			for (let x = 0; x < 8 - side; x++)
				for (const column of [60 + x, 339 - x])
					pale.data.fill(
						243,
						((60 + side) * 400 + column) * 4,
						((60 + side) * 400 + column) * 4 + 3,
					);
		const { box, radius } = findPiece(pale, label(80, 80, 60, 8), "card");
		const [x, y, width, height] = inPixels(box);
		expect(Math.abs(x - 61)).toBeLessThanOrEqual(2);
		expect(Math.abs(y - 61)).toBeLessThanOrEqual(2);
		expect(Math.abs(width - 278)).toBeLessThanOrEqual(4);
		expect(Math.abs(height - 118)).toBeLessThanOrEqual(4);
		expect(radius * 400).toBeGreaterThan(4);
	});

	it("takes the label with some room when there is no button", () => {
		const { box } = findPiece(
			paint([[180, 140, 40, 10, 20]]),
			label(180, 140, 40, 10),
			"button",
		);
		expect(box.width).toBeGreaterThan(0.1);
		expect(box.width).toBeLessThan(0.3);
		expect(box.x).toBeLessThan(0.45);
	});
});

describe("the room in front of the camera", () => {
	it("leaves a point at depth 0 where it is, and makes what is closer larger", () => {
		const on = place({ x: 100, y: -50 });
		expect(seen(on, 10, 20)).toEqual({ x: 110, y: -30 });
		expect(seen(shifted(on, 0, 0, 500), 10, 20).x).toBeGreaterThan(110);
	});

	it("turns the right side away from the camera", () => {
		const { x } = seen(place({ x: 0, y: 0 }, { y: 40 }), 100, 0);
		expect(x).toBeGreaterThan(0);
		expect(x).toBeLessThan(100 * Math.cos((40 * Math.PI) / 180));
	});
});

describe("scenes", () => {
	const app = { texture: {}, width: 1920, height: 1280, isShape: false } as Picture;
	const title = {
		...layWords("It finds it", { width: 600, height: 400, size: 150, align: "left" }, measure),
	};
	const words = { ...title, words: title.words.map((word) => ({ ...word, picture: app })) };
	const props: Props = {
		app,
		still: app,
		piece: { box: { x: 0.8, y: 0.05, width: 0.12, height: 0.05 }, radius: 0.005 },
		title: words,
		line: words,
		link: words,
		icon: app,
	};
	const times = { start: 0, length: 4, beat: 0.5, tone: "dark" } as const;
	const clip = { source: 0, moments: [{ at: 0, shows: 0 }] };
	const box = { x: 0.8, y: 0.05, width: 0.1, height: 0.03 };
	const scenes: PlannedScene[] = [
		{ kind: "say", ...times, text: "It finds it" },
		{ kind: "reveal", ...times, text: "It finds it", clip, turn: 2 },
		{
			kind: "step",
			...times,
			text: "It finds it",
			clip,
			box,
			lifts: "button",
			press: 2,
			side: "right",
		},
		{ kind: "step", ...times, clip, box, lifts: "panel", side: "left" },
		{ kind: "end", ...times, name: "It finds it", line: "x", link: "y", icon: 0 },
	];
	const stage = createStage(1920, USUAL_COLORS);

	it.each(scenes)("$kind keeps its sheets in order, so their blur is right", (scene) => {
		const count = viewOf(scene, 0, props, stage).sheets.length;
		for (let now = 0; now < scene.length; now += 1 / 30) {
			const { sheets } = viewOf(scene, now, props, stage);
			expect(sheets.length).toBe(count);
			for (const { on, x, y, width, height, opacity = 1 } of sheets) {
				expect([...on, x, y, width, height, opacity].every(Number.isFinite)).toBe(true);
				expect(opacity).toBeLessThanOrEqual(1.0001);
			}
		}
	});

	it("moves fast into a scene and hardly at all in the middle of it", () => {
		const [say] = scenes;
		const move = (now: number) =>
			farthestMove(
				viewOf(say, now, props, stage).sheets,
				viewOf(say, now + 1 / 60, props, stage).sheets,
			);
		const fastest = Math.max(...[0.15, 0.2, 0.25, 0.3].map(move));
		expect(fastest).toBeGreaterThan(8 * move(2.5));
	});

	it("takes the button as it was before it was pressed", () => {
		const still = { ...app, width: 1919 };
		const { sheets } = viewOf(scenes[2], 1.8, { ...props, still }, stage);
		expect(sheets.some(({ picture }) => picture === still)).toBe(true);
	});
});
