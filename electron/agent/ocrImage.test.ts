import { expect, it } from "vitest";
import { prepareOcrImage, toOcrPgm } from "./ocrImage";

const bgra = (...pixels: number[][]) => Buffer.from(pixels.flatMap((p) => [...p, 255]));

/** The file's header and its gray levels. */
const read = (pgm: Buffer) => {
	const start = pgm.indexOf("\n255\n") + 5;
	return [pgm.subarray(0, start).toString(), [...pgm.subarray(start)]];
};

it("turns a dark-theme screenshot into dark text on a light background", () => {
	// Mostly near-black background with one light pixel of text.
	const bitmap = bgra([20, 20, 20], [25, 25, 25], [30, 30, 30], [240, 240, 240]);
	expect(read(toOcrPgm(bitmap, 2, 2))).toEqual(["P5\n2 2\n255\n", [235, 230, 225, 15]]);
});

it("leaves a light screenshot the right way round, in grayscale", () => {
	const bitmap = bgra([250, 250, 250], [0, 0, 255], [255, 0, 0], [255, 255, 255]);
	// Pure red has luma 76 and pure blue 29.
	expect(read(toOcrPgm(bitmap, 4, 1))).toEqual(["P5\n4 1\n255\n", [250, 76, 29, 255]]);
});

it("uses the image as is outside Electron", async () => {
	const png = Buffer.from("not really a png");
	expect(await prepareOcrImage(png)).toEqual({ image: png, scale: 1 });
});
