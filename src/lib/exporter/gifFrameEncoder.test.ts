import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import GIFEncoder from "gif.js/src/GIFEncoder.js";
import { describe, expect, it } from "vitest";
import { encodeGifFrame, type GifFrame } from "./gifFrameEncoder";
import { leaveOutShown } from "./gifShown";

const ffmpeg: string = createRequire(import.meta.url)("ffmpeg-static");

type Color = [number, number, number];
type Picture = (x: number, y: number) => Color;
type Size = { width: number; height: number };

function image({ width, height }: Size, color: Picture) {
	const data = new Uint8ClampedArray(width * height * 4);
	for (let y = 0, at = 0; y < height; y++)
		for (let x = 0; x < width; x++, at += 4) data.set([...color(x, y), 255], at);
	return data;
}

/** The GIF of these pictures, made as an export makes it. */
function animation(size: Size, pictures: Uint8ClampedArray[], options: Partial<GifFrame> = {}) {
	let shown: Uint8ClampedArray | undefined;
	const frames = pictures.map((picture, index) => {
		const data = picture.slice();
		if (shown) leaveOutShown(data, shown);
		else shown = data.slice();
		return Buffer.from(
			encodeGifFrame({ ...size, index, delay: 100, repeat: 0, ...options, data }),
		);
	});
	return { gif: Buffer.concat([...frames, Buffer.from([0x3b])]), frames };
}

/** What a viewer sees: every frame as RGB. */
function play(gif: Buffer, { width, height }: Size) {
	const { stdout, stderr } = spawnSync(
		ffmpeg,
		"-v error -f gif -i pipe:0 -fps_mode passthrough -pix_fmt rgb24 -f rawvideo pipe:1".split(
			" ",
		),
		{ input: gif, maxBuffer: 256 * 1024 * 1024 },
	);
	expect(stderr.toString()).toBe("");
	const bytes = width * height * 3;
	return Array.from({ length: stdout.length / bytes }, (_, index) =>
		stdout.subarray(index * bytes, (index + 1) * bytes),
	);
}

/** The largest and the usual difference to the original. */
function difference(seen: Buffer, picture: Uint8ClampedArray) {
	let largest = 0;
	let sum = 0;
	for (let pixel = 0; pixel < picture.length / 4; pixel++)
		for (let part = 0; part < 3; part++) {
			const apart = Math.abs(seen[pixel * 3 + part] - picture[pixel * 4 + part]);
			largest = Math.max(largest, apart);
			sum += apart;
		}
	return { largest, usual: sum / seen.length };
}

let state = 1;
const random = () => {
	state = (state * 16807) % 2147483647;
	return state % 256;
};
const white: Color = [255, 255, 255];
const text: Picture = (x, y) => (x % 9 < 2 && y % 7 ? [20, 30, 40] : white);
const gradient: Picture = (x, y) => [x * 1.6, y * 2.8, 255 - x];

describe("GIF frame encoding", () => {
	it.each<[string, Size, Picture]>([
		["text on white", { width: 120, height: 80 }, text],
		["one color", { width: 64, height: 48 }, () => [0, 0, 0]],
		["one column", { width: 1, height: 700 }, (_x, y) => [y / 3, 0, 90]],
		["one pixel", { width: 1, height: 1 }, () => [12, 34, 56]],
	])("shows %s exactly as it is", (_name, size, color) => {
		const pictures = [image(size, color), image(size, (x, y) => color(size.width - 1 - x, y))];
		const seen = play(animation(size, pictures).gif, size);
		expect(seen).toHaveLength(2);
		for (const [index, picture] of pictures.entries())
			expect(difference(seen[index], picture).largest).toBe(0);
	});

	it("stays close to pictures with more colors than a GIF has", () => {
		const size = { width: 160, height: 90 };
		const pictures = [0, 3, 9].map((shift) =>
			image(size, (x, y) => gradient((x + shift) % 160, y)),
		);
		const seen = play(animation(size, pictures).gif, size);
		for (const [index, picture] of pictures.entries())
			expect(difference(seen[index], picture).usual).toBeLessThan(7);
	});

	it("shows many pictures one after the other, whatever changes", () => {
		for (let round = 0; round < 12; round++) {
			const size = { width: 5 + (random() % 60), height: 5 + (random() % 40) };
			const colors = Array.from(
				{ length: 2 + (random() % 60) },
				(): Color => [random(), random(), random()],
			);
			const pictures = [image(size, () => colors[random() % colors.length])];
			for (let index = 1; index < 6; index++) {
				const next = pictures[index - 1].slice();
				const changes = random() % 3 === 0 ? 0 : random() * 2;
				for (let change = 0; change < changes; change++)
					next.set(
						colors[random() % colors.length],
						((random() * random()) % (size.width * size.height)) * 4,
					);
				pictures.push(next);
			}
			const seen = play(animation(size, pictures).gif, size);
			expect(seen).toHaveLength(pictures.length);
			for (const [index, picture] of pictures.entries())
				expect(difference(seen[index], picture).largest).toBeLessThanOrEqual(4);
		}
	});

	it("keeps what stays when the rest needs every color", () => {
		const size = { width: 90, height: 60 };
		const before = image(size, text);
		const after = image(size, (x, y) =>
			(x + y) % 5 === 0 ? text(x, y) : [random(), random(), random()],
		);
		const seen = play(animation(size, [before, after]).gif, size)[1];
		for (let y = 0; y < size.height; y++)
			for (let x = 0; x < size.width; x++)
				if ((x + y) % 5 === 0) {
					const at = (y * size.width + x) * 3;
					expect([...seen.subarray(at, at + 3)]).toEqual(text(x, y));
				}
	});

	it("only writes what is new", () => {
		const size = { width: 320, height: 200 };
		const still = image(size, gradient);
		const dot = still.slice();
		dot.set([255, 0, 0], (100 * 320 + 200) * 4);
		const { frames, gif } = animation(size, [still, still, dot, dot, still]);
		// Nothing at all, one pixel, nothing, and the pixel again.
		for (const frame of frames.slice(1)) expect(frame.length).toBeLessThan(40);
		const seen = play(gif, size);
		expect(seen).toHaveLength(5);
		expect([...seen[3].subarray((100 * 320 + 200) * 3).subarray(0, 3)]).toEqual([255, 0, 0]);
	});

	it("ignores the noise of a video, but not a slow change", () => {
		const size = { width: 40, height: 40 };
		const gray = (value: number) => image(size, () => [value, value, value]);
		const { frames, gif } = animation(size, [100, 102, 99, 104, 105, 107, 110].map(gray));
		expect(frames.map((frame) => frame.length > 45)).toEqual([
			true,
			false,
			false,
			false,
			true,
			false,
			true,
		]);
		const seen = play(gif, size).map((picture) => picture[0]);
		expect(seen).toEqual([100, 100, 100, 100, 105, 105, 110]);
	});

	it("is much smaller than whole frames with noise in them", () => {
		const size = { width: 320, height: 200 };
		const pictures = Array.from({ length: 6 }, (_, frame) =>
			image(size, (x, y) =>
				x > 40 + frame * 9 && x < 60 + frame * 9 && y > 90 && y < 110
					? [57, 103, 223]
					: gradient(x / 2, y / 2),
			),
		);
		const encoder = new GIFEncoder(size.width, size.height);
		encoder.writeHeader();
		encoder.setDither("FloydSteinberg");
		for (const picture of pictures) encoder.addFrame(picture);
		const { pages, cursor } = encoder.stream();
		const before = (pages.length - 1) * pages[0].length + cursor;
		expect(animation(size, pictures).gif.length).toBeLessThan(before / 5);
	});

	it("keeps the delay and the number of repeats", () => {
		const size = { width: 8, height: 8 };
		const pictures = [image(size, () => [1, 2, 3]), image(size, () => [90, 2, 3])];
		const { frames } = animation(size, pictures, { delay: 400, repeat: 3 });
		for (const frame of frames) {
			const control = frame.indexOf(Buffer.from([0x21, 0xf9, 4]));
			expect(frame.readUInt16LE(control + 4)).toBe(40);
		}
		const loop = (gif: Buffer) => {
			const at = gif.indexOf("NETSCAPE2.0");
			return at < 0 ? null : gif.readUInt16LE(at + 13);
		};
		expect(loop(frames[0])).toBe(3);
		expect(loop(animation(size, pictures).gif)).toBe(0);
		expect(loop(animation(size, pictures, { repeat: -1 }).gif)).toBeNull();
	});
});
