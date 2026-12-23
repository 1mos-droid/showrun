import { expect, it } from "vitest";
import {
	backgroundOf,
	doubleSize,
	lumaOf,
	prepareLuma,
	prepareOcrImage,
	toOcrPgm,
} from "./ocrImage";

const WIDTH = 40;
const HEIGHT = 20;

/** A picture filled with one gray, then painted over with rectangles of others. */
function picture(gray: number, ...parts: Array<[number, number, number, number, number]>) {
	const luma = new Uint8Array(WIDTH * HEIGHT).fill(gray);
	for (const [x, y, width, height, value] of parts)
		for (let row = y; row < y + height; row++)
			luma.fill(value, row * WIDTH + x, row * WIDTH + x + width);
	return luma;
}
const at = (x: number, y: number) => y * WIDTH + x;

/** The file's header and its gray levels. */
const read = (pgm: Buffer) => {
	const start = pgm.indexOf("\n255\n") + 5;
	return { header: pgm.subarray(0, start).toString(), gray: pgm.subarray(start) };
};
const prepared = (luma: Uint8Array) =>
	read(
		toOcrPgm(luma, WIDTH, HEIGHT, {
			values: backgroundOf(luma, WIDTH, HEIGHT),
			width: WIDTH,
			height: HEIGHT,
		}),
	).gray;

it("weighs the colours like the eye does", () => {
	const bgra = Uint8Array.from([0, 0, 255, 255, 255, 0, 0, 255, 255, 255, 255, 255]);
	// Pure red, pure blue, white.
	expect([...lumaOf(bgra)]).toEqual([77, 29, 255]);
});

it("turns light text dark on every background of one screen", () => {
	// A white page with a dark button on the right: dark text left, light text on the button.
	const gray = prepared(picture(250, [10, 9, 1, 3, 20], [22, 2, 16, 16, 60], [30, 9, 1, 3, 245]));
	expect(gray[at(10, 10)]).toBeLessThan(10);
	expect(gray[at(30, 10)]).toBeLessThan(10);
	expect(gray[at(5, 10)]).toBe(255);
	expect(gray[at(26, 10)]).toBe(255);
});

it("does the same for a dark app", () => {
	const gray = prepared(picture(22, [10, 9, 1, 3, 235]));
	expect(gray[at(10, 10)]).toBeLessThan(10);
	expect(gray[at(5, 10)]).toBe(255);
});

it("keeps noise and soft shades out", () => {
	const luma = picture(240, [0, 0, 20, HEIGHT, 230]);
	for (let i = 0; i < luma.length; i += 3) luma[i] += 6;
	expect(prepared(luma).every((value) => value === 255)).toBe(true);
});

it("reads a pattern without any flat spot as it is", () => {
	const luma = new Uint8Array(WIDTH * HEIGHT).map((_, i) => (i % 2 ? 200 : 40));
	const gray = prepared(luma);
	expect(gray[at(11, 10)]).toBeGreaterThan(gray[at(10, 10)]);
});

it("doubles the size without moving or blurring anything", () => {
	const flat = doubleSize(new Uint8Array(12).fill(200), 4, 3);
	expect(flat).toHaveLength(48);
	expect(flat.every((value) => value === 200)).toBe(true);
	// Black left of the middle and white right of it, in both directions.
	const across = doubleSize(Uint8Array.from([0, 0, 0, 255, 255, 255]), 6, 1);
	const down = doubleSize(Uint8Array.from([0, 0, 0, 255, 255, 255]), 1, 6);
	const steps = [0, 0, 0, 0, 0, 52, 203, 255, 255, 255, 255, 255];
	expect([...across.slice(0, 12)]).toEqual(steps);
	expect([...down].filter((_, i) => i % 2 === 0)).toEqual(steps);
});

it("prepares an enlarged copy", async () => {
	const { header, gray } = read(await prepareLuma(new Uint8Array(24).fill(200), 6, 4));
	expect(header).toBe("P5\n12 8\n255\n");
	expect(gray).toHaveLength(96);
});

it("uses the image as is outside Electron", async () => {
	const png = Buffer.from("not really a png");
	expect(await prepareOcrImage(png)).toEqual({ image: png, scale: 1 });
});
