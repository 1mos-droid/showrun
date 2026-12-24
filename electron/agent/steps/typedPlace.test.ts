import { describe, expect, it } from "vitest";
import type { AgentStep } from "../../../src/shared/agentSteps";
import { findStepTargets } from "./stepTargets";
import { findTypedPlace } from "./typedPlace";
import type { GrayPicture } from "./videoPictures";

const WIDTH = 960;
const HEIGHT = 640;

type Words = { x: number; y: number; letters: number };

/** A light screen with dark strokes for letters, 9 pixels each and 14 high. */
function screen(words: readonly Words[], size = 1): GrayPicture {
	const [width, height] = [WIDTH * size, HEIGHT * size];
	const luma = new Uint8Array(width * height).fill(240);
	for (const { x, y, letters } of words)
		for (let letter = 0; letter < letters; letter++)
			for (let down = 0; down < 14 * size; down++) {
				const from = (y * size + down) * width + (x + letter * 9) * size;
				luma.fill(30, from, from + 5 * size);
			}
	return { luma, width, height };
}

const inPixels = (box: ReturnType<typeof findTypedPlace>) =>
	box && {
		left: Math.round(box.x * WIDTH),
		right: Math.round((box.x + box.width) * WIDTH),
		top: Math.round(box.y * HEIGHT),
		bottom: Math.round((box.y + box.height) * HEIGHT),
	};

/** Whether a box goes around some words, give or take a square of the comparison. */
function expectAround(box: ReturnType<typeof findTypedPlace>, { x, y, letters }: Words) {
	const found = inPixels(box);
	expect(found).toBeDefined();
	expect(Math.abs((found?.left ?? 0) - x)).toBeLessThanOrEqual(8);
	expect(Math.abs((found?.right ?? 0) - (x + letters * 9))).toBeLessThanOrEqual(12);
	expect(Math.abs((found?.top ?? 0) - y)).toBeLessThanOrEqual(8);
	expect(Math.abs((found?.bottom ?? 0) - (y + 14))).toBeLessThanOrEqual(8);
}

const label = { x: 40, y: 40, letters: 6 };
const field = { x: 300, y: 310 };
/** What a search finds, in a list below it. */
const rows = (...lengths: number[]) =>
	lengths.map((letters, index) => ({ x: 220, y: 400 + index * 50, letters }));

describe("finding typed text", () => {
	it.each([1, 2])("sees the one line that is new, with %i pixels per point", (scale) => {
		const pictures = [0, 4, 8].map((letters) =>
			screen([label, { ...field, letters }], scale),
		) as [GrayPicture, GrayPicture, GrayPicture];
		expectAround(findTypedPlace({ pictures, scale }), { ...field, letters: 8 });
	});

	it("looks beside what was clicked when a search changes the whole list", () => {
		const search = { x: 500, y: 32 };
		const pictures: [GrayPicture, GrayPicture, GrayPicture] = [
			screen([label, ...rows(12, 9, 14, 7)]),
			screen([label, { ...search, letters: 2 }, ...rows(9, 14)]),
			screen([label, { ...search, letters: 5 }, ...rows(14)]),
		];
		const clicked = { cx: 600 / WIDTH, cy: 40 / HEIGHT };
		expectAround(findTypedPlace({ pictures, clicked, scale: 1 }), { ...search, letters: 5 });
		// Without a click, the letters that follow each other give it away.
		expectAround(findTypedPlace({ pictures, scale: 1 }), { ...search, letters: 5 });
		// A click somewhere else opened the search.
		expectAround(findTypedPlace({ pictures, clicked: { cx: 0.1, cy: 0.97 }, scale: 1 }), {
			...search,
			letters: 5,
		});
	});

	it("takes several lines of text as one place", () => {
		const lines = (count: number) =>
			Array.from({ length: count }, (_, index) => ({
				x: 100,
				y: 100 + 20 * index,
				letters: 40,
			}));
		const pictures: [GrayPicture, GrayPicture, GrayPicture] = [
			screen([]),
			screen(lines(2)),
			screen(lines(5)),
		];
		const found = inPixels(findTypedPlace({ pictures, letters: 200, scale: 1 }));
		expect(found?.left).toBeLessThanOrEqual(100);
		expect(found?.bottom).toBeGreaterThanOrEqual(190);
	});

	it("doesn't guess", () => {
		const still = screen([label]);
		expect(findTypedPlace({ pictures: [still, still, still], scale: 1 })).toBeUndefined();
		// Another window came up.
		const dark: GrayPicture = { ...still, luma: new Uint8Array(WIDTH * HEIGHT).fill(20) };
		expect(findTypedPlace({ pictures: [still, still, dark], scale: 1 })).toBeUndefined();
		// Two lines appeared at once, and neither was clicked.
		const two = screen([label, ...rows(8, 8)]);
		expect(findTypedPlace({ pictures: [still, two, two], scale: 1 })).toBeUndefined();
	});
});

describe("steps that type", () => {
	const type = (id: string, startMs: number, more: Partial<AgentStep> = {}): AgentStep => ({
		id,
		action: "type",
		startMs,
		endMs: startMs + 800,
		...more,
	});
	const click: AgentStep = {
		id: "open",
		action: "click",
		startMs: 500,
		endMs: 900,
		at: { cx: 0.9, cy: 0.05 },
		label: "New",
	};

	it("looks at the video before, during and after, but never past the next step", async () => {
		const asked: number[] = [];
		async function* pictures(times: number[]) {
			for (const ms of times) {
				asked.push(ms);
				const letters = Math.min(8, Math.max(0, Math.ceil((ms - 1000) / 100)));
				yield screen([label, { ...field, letters: ms > 1840 ? 0 : letters }]);
			}
		}
		const steps = [
			click,
			type("name", 1000, { secret: true }),
			{ id: "wait", action: "wait", startMs: 1800, endMs: 1850 } as const,
			{ id: "ok", action: "keys", startMs: 1850, endMs: 1900, keys: "enter" } as const,
		];
		const onProgress = (done: number, total: number) => expect([done, total]).toEqual([1, 1]);
		const found = await findStepTargets(steps, { pictures, ocr: async () => "", onProgress });
		expect(asked).toEqual([980, 1475, 1830]);
		expect([...found.keys()]).toEqual(["name"]);
		expectAround(found.get("name")?.typedAt, { ...field, letters: 8 });
	});

	it("asks nothing about typing whose place is known", async () => {
		const pictures = () => {
			throw new Error("No picture is needed.");
		};
		const known = [
			type("web", 1000, { at: { cx: 0.5, cy: 0.5 } }),
			type("found", 2000, { typedAt: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 } }),
		];
		expect((await findStepTargets(known, { pictures, ocr: async () => "" })).size).toBe(0);
	});
});
