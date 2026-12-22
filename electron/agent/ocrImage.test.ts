import { expect, it } from "vitest";
import { prepareOcrBitmap, prepareOcrImage } from "./ocrImage";

const bgra = (...pixels: number[][]) => Buffer.from(pixels.flatMap((p) => [...p, 255]));

it("turns a dark-theme screenshot into dark text on a light background", () => {
	// Mostly near-black background with one light pixel of text.
	const bitmap = bgra([20, 20, 20], [25, 25, 25], [30, 30, 30], [240, 240, 240]);
	expect(prepareOcrBitmap(bitmap)).toBe(true);
	expect([...bitmap.subarray(0, 3)]).toEqual([235, 235, 235]);
	expect([...bitmap.subarray(12, 15)]).toEqual([15, 15, 15]);
	expect(bitmap[3]).toBe(255);
});

it("leaves a light screenshot the right way round, in grayscale", () => {
	const bitmap = bgra([250, 250, 250], [0, 0, 255]);
	expect(prepareOcrBitmap(bitmap)).toBe(false);
	// Pure red has luma 76.
	expect([...bitmap.subarray(4, 7)]).toEqual([76, 76, 76]);
});

it("uses the image as is outside Electron", async () => {
	const png = Buffer.from("not really a png");
	expect(await prepareOcrImage(png)).toEqual({ image: png, scale: 1 });
});
