import GIFEncoder from "gif.js/src/GIFEncoder.js";
import { describe, expect, it } from "vitest";
import { encodeGifFrame, type GifFrame } from "./gifFrameEncoder";

/** What gif.js writes for the same frame in its own worker. */
function encodeWithGifJs({ index, width, height, delay, repeat, data }: GifFrame) {
	const encoder = new GIFEncoder(width, height);
	if (index === 0) encoder.writeHeader();
	else encoder.firstFrame = false;
	encoder.setRepeat(repeat);
	encoder.setDelay(delay);
	encoder.setDither("FloydSteinberg");
	encoder.addFrame(data);
	const { pages, cursor } = encoder.stream();
	return Buffer.concat([...pages.slice(0, -1), pages[pages.length - 1].subarray(0, cursor)]);
}

function image(
	width: number,
	height: number,
	color: (x: number, y: number) => [number, number, number],
) {
	const data = new Uint8ClampedArray(width * height * 4);
	for (let y = 0, at = 0; y < height; y++) {
		for (let x = 0; x < width; x++, at += 4) data.set([...color(x, y), 255], at);
	}
	return { width, height, data };
}

let state = 1;
const random = () => {
	state = (state * 16807) % 2147483647;
	return state % 256;
};

describe("GIF frame encoding", () => {
	it.each([
		["a gradient", image(160, 90, (x, y) => [x * 1.6, y * 2.8, 255 - x])],
		[
			"text on white",
			image(120, 80, (x, y) => (x % 9 < 2 && y % 7 ? [20, 30, 40] : [255, 255, 255])),
		],
		["noise", image(97, 61, () => [random(), random(), random()])],
		["black", image(64, 48, () => [0, 0, 0])],
		["one row", image(700, 1, (x) => [x / 3, 128, 255 - x / 3])],
		["one column", image(1, 700, (_x, y) => [y / 3, 0, 90])],
		["one pixel", image(1, 1, () => [12, 34, 56])],
	])("writes the same bytes as gif.js for %s", (_name, frame) => {
		for (const index of [0, 5]) {
			const job = { ...frame, index, delay: 67, repeat: 0 };
			expect(Buffer.from(encodeGifFrame(job)).equals(encodeWithGifJs(job))).toBe(true);
		}
	});

	it("keeps the delay and the number of repeats", () => {
		const frame = { ...image(8, 8, () => [1, 2, 3]), index: 0 };
		for (const settings of [
			{ delay: 40, repeat: 3 },
			{ delay: 1000, repeat: -1 },
		]) {
			const job = { ...frame, ...settings };
			expect(Buffer.from(encodeGifFrame(job)).equals(encodeWithGifJs(job))).toBe(true);
		}
	});
});
