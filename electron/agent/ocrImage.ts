import { setImmediate } from "node:timers/promises";

// Tesseract reads dark text on white best, at roughly twice the size most
// interface text is drawn. Apps mix light panels, dark sidebars and coloured
// buttons on one screen, and Tesseract splits the whole picture into dark and
// light once, so it loses the text on whatever doesn't fit: often the main
// button. Screenshots are prepared first: every spot is compared with the
// background around it, which turns all text dark and everything behind it white.

/** Scale applied before reading text; boxes are divided by it afterwards. */
export const OCR_UPSCALE = 2;

/** Neighbouring pixels further apart than this are an edge, not noise or a gradient. */
const EDGE = 28;
/** Pixels this close to an edge may belong to a letter; the others are background. */
const EDGE_REACH = 2;
/** Text is never further from its background than this. */
const MAX_REACH = 60;
/** Differences this small are noise; the rest is strengthened so grey text turns dark. */
const NOISE = 12;
const GAIN = 1.8;

/** Rec. 601 luma from a BGRA bitmap. */
export function lumaOf(bitmap: Uint8Array, pixels = bitmap.length / 4): Uint8Array {
	const luma = new Uint8Array(pixels);
	for (let i = 0, o = 0; i < pixels; i++, o += 4)
		luma[i] = (bitmap[o] * 29 + bitmap[o + 1] * 150 + bitmap[o + 2] * 77 + 128) >> 8;
	return luma;
}

/** Marks pixels with an edge at most EDGE_REACH pixels away, so what is left is flat. */
function nearEdges(luma: Uint8Array, width: number, height: number): Uint8Array {
	const pixels = width * height;
	const edge = new Uint8Array(pixels);
	for (let y = 0, i = 0; y < height; y++)
		for (let x = 0; x < width; x++, i++) {
			if (x && Math.abs(luma[i] - luma[i - 1]) > EDGE) edge[i] = edge[i - 1] = 1;
			if (y && Math.abs(luma[i] - luma[i - width]) > EDGE) edge[i] = edge[i - width] = 1;
		}
	const inRow = new Uint8Array(pixels);
	for (let y = 0, i = 0; y < height; y++)
		for (let x = 0; x < width; x++, i++) {
			if (!edge[i]) continue;
			const end = i + Math.min(EDGE_REACH, width - 1 - x);
			for (let j = i - Math.min(EDGE_REACH, x); j <= end; j++) inRow[j] = 1;
		}
	const near = new Uint8Array(pixels);
	for (let y = 0; y < height; y++) {
		const last = Math.min(height - 1, y + EDGE_REACH);
		for (let from = Math.max(0, y - EDGE_REACH); from <= last; from++)
			for (let i = y * width, j = from * width, end = i + width; i < end; i++, j++)
				near[i] |= inRow[j];
	}
	return near;
}

/** The colour behind each pixel: that of the nearest flat spot left, right, above or below. */
export function backgroundOf(luma: Uint8Array, width: number, height: number): Uint8Array {
	const pixels = width * height;
	const near = nearEdges(luma, width, height);
	const background = new Uint8Array(pixels);
	const distance = new Uint8Array(pixels).fill(255);
	/** Carries the last flat colour along a row or column. */
	const sweep = (start: number, count: number, step: number) => {
		let value = 0;
		let steps = 255;
		for (let n = 0, i = start; n < count; n++, i += step) {
			if (!near[i]) {
				value = luma[i];
				steps = 0;
			} else if (steps < 255) steps++;
			if (steps < distance[i]) {
				distance[i] = steps;
				background[i] = value;
			}
		}
	};
	for (let y = 0; y < height; y++) {
		sweep(y * width, width, 1);
		sweep((y + 1) * width - 1, width, -1);
	}
	for (let x = 0; x < width; x++) {
		sweep(x, height, width);
		sweep((height - 1) * width + x, height, -width);
	}
	// A photo has no flat spots; leave it to Tesseract as it is.
	for (let i = 0; i < pixels; i++) if (distance[i] > MAX_REACH) background[i] = 255;
	return background;
}

/**
 * Turns an enlarged screenshot into a grayscale PGM file with dark text on
 * white, given the background of the original size. PGM is not compressed:
 * compressing a PNG only for Tesseract to unpack it kept the main thread busy
 * for most of the preparation.
 */
export function toOcrPgm(
	luma: Uint8Array,
	width: number,
	height: number,
	background: { values: Uint8Array; width: number; height: number },
): Buffer {
	const header = Buffer.from(`P5\n${width} ${height}\n255\n`);
	const pgm = Buffer.alloc(header.length + width * height);
	header.copy(pgm);
	const columns = new Uint32Array(width);
	for (let x = 0; x < width; x++)
		columns[x] = Math.min(background.width - 1, Math.floor((x * background.width) / width));
	for (let y = 0, i = 0, o = header.length; y < height; y++) {
		const row =
			Math.min(background.height - 1, Math.floor((y * background.height) / height)) *
			background.width;
		for (let x = 0; x < width; x++, i++, o++) {
			const difference = Math.abs(luma[i] - background.values[row + columns[x]]) - NOISE;
			pgm[o] = difference <= 0 ? 255 : Math.max(0, 255 - difference * GAIN);
		}
	}
	return pgm;
}

/** The parts of Electron's image tools this needs. */
type Bitmap = {
	getSize(): { width: number; height: number };
	toBitmap(): Uint8Array;
	resize(options: { width: number; height: number; quality: "best" }): Bitmap;
};

/**
 * Prepares a decoded screenshot for reading, at OCR_UPSCALE times its size.
 * It pauses between its parts: a full screen takes a few hundred milliseconds,
 * and the main process also follows the pointer of a running recording.
 */
export async function prepareBitmap(source: Bitmap): Promise<Buffer> {
	const { width, height } = source.getSize();
	const small = lumaOf(source.toBitmap());
	await setImmediate();
	const values = backgroundOf(small, width, height);
	await setImmediate();
	const large = source.resize({
		width: width * OCR_UPSCALE,
		height: height * OCR_UPSCALE,
		quality: "best",
	});
	await setImmediate();
	const size = large.getSize();
	const luma = lumaOf(large.toBitmap());
	await setImmediate();
	return toOcrPgm(luma, size.width, size.height, { values, width, height });
}

/**
 * Enlarges a PNG screenshot and prepares it for Tesseract with Electron's
 * image tools. Outside Electron (tests, scripts) the image is used as is,
 * at scale 1.
 */
export async function prepareOcrImage(png: Buffer): Promise<{ image: Buffer; scale: number }> {
	try {
		const { nativeImage } = await import("electron");
		if (!nativeImage) return { image: png, scale: 1 };
		const source = nativeImage.createFromBuffer(png);
		if (source.isEmpty()) return { image: png, scale: 1 };
		return { image: await prepareBitmap(source), scale: OCR_UPSCALE };
	} catch {
		return { image: png, scale: 1 };
	}
}
