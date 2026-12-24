import GIFEncoder from "gif.js/src/GIFEncoder.js";

// A recording of a screen hardly changes from one frame to the next. Each frame of
// the GIF only draws what is new, on top of the last one. There is no dithering:
// its noise would be new in every frame, and it makes text and flat colors worse.

export interface GifFrame {
	/** The first frame also writes the header and the loop setting of the file. */
	index: number;
	width: number;
	height: number;
	delay: number;
	repeat: number;
	/** RGBA. Pixels without alpha stay as they are, except in the first frame. See gifShown.ts. */
	data: Uint8ClampedArray;
}

type Part = { left: number; top: number; width: number; height: number };

const CACHE_BITS = 14;

// gif.js assigns these without declaring them, which throws in a module unless they exist.
Object.assign(globalThis, { n_bits: 0, remaining: 0, curPixel: 0 });

/** The smallest part with everything new. One pixel when nothing is, for a frame must have something. */
function partToDraw({ index, width, height, data }: GifFrame): Part {
	if (index === 0) return { left: 0, top: 0, width, height };
	let [left, right, top, bottom] = [width, -1, 0, 0];
	for (let y = 0, at = 3; y < height; y++) {
		for (let x = 0; x < width; x++, at += 4) {
			if (data[at] === 0) continue;
			if (right < 0) top = y;
			if (x < left) left = x;
			if (x > right) right = x;
			bottom = y;
		}
	}
	if (right < 0) return { left: 0, top: 0, width: 1, height: 1 };
	return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

function cutOut({ width, height, data }: GifFrame, part: Part): Uint8ClampedArray {
	if (part.width === width && part.height === height) return data;
	const own = new Uint8ClampedArray(part.width * part.height * 4);
	for (let y = 0; y < part.height; y++) {
		const from = ((part.top + y) * width + part.left) * 4;
		own.set(data.subarray(from, from + part.width * 4), y * part.width * 4);
	}
	return own;
}

class FrameEncoder extends GIFEncoder {
	/** The color that leaves a pixel as it is, if the frame needs it. */
	private clear = -1;

	constructor(
		private part: Part,
		private data: Uint8ClampedArray,
	) {
		super(part.width, part.height);
	}

	private stays(pixel: number) {
		return !this.firstFrame && this.data[pixel * 4 + 3] === 0;
	}

	override analyzePixels() {
		if (this.takeFewColors()) return;
		// Brings the colors down to 256.
		super.analyzePixels();
		if (!this.firstFrame) this.keepUsedColors();
	}

	/** Sets the palette of a frame after the first, which is no longer than it must be. */
	private setPalette(colors: number[], hasClear: boolean) {
		const count = colors.length / 3 + (hasClear ? 1 : 0);
		this.colorDepth = this.firstFrame ? 8 : Math.max(1, Math.ceil(Math.log2(count)));
		this.palSize = this.colorDepth - 1;
		this.clear = hasClear ? colors.length / 3 : -1;
		while (colors.length < 3 << this.colorDepth) colors.push(0);
		this.colorTab = colors;
	}

	/** With few colors, as in a small part of an app, each one stays exactly as it is. */
	private takeFewColors(): boolean {
		const { data } = this;
		const count = data.length / 4;
		const indices = new Uint8Array(count);
		const known = new Map<number, number>();
		const colors: number[] = [];
		let hasClear = false;
		let last = -1;
		let index = 0;
		for (let pixel = 0, at = 0; pixel < count; pixel++, at += 4) {
			if (this.stays(pixel)) {
				hasClear = true;
				continue;
			}
			const color = (data[at] << 16) | (data[at + 1] << 8) | data[at + 2];
			if (color !== last) {
				last = color;
				const found = known.get(color);
				if (found === undefined) {
					// One is left for the pixels that stay.
					if (known.size === 255) return false;
					index = known.size;
					known.set(color, index);
					colors.push(data[at], data[at + 1], data[at + 2]);
				} else index = found;
			}
			indices[pixel] = index;
		}
		this.setPalette(colors, hasClear);
		if (hasClear)
			for (let pixel = 0; pixel < count; pixel++)
				if (this.stays(pixel)) indices[pixel] = this.clear;
		this.indexedPixels = indices;
		return true;
	}

	/**
	 * gif.js searches the palette again for each pixel, which takes most of the time of an
	 * export. Few colors are new, so this remembers the last ones. The result is the same.
	 */
	override indexPixels() {
		const { pixels } = this;
		const indices = new Uint8Array(pixels.length / 3);
		const cachedColors = new Int32Array(1 << CACHE_BITS).fill(-1);
		const cachedIndices = new Uint8Array(1 << CACHE_BITS);
		for (let pixel = 0, at = 0; pixel < indices.length; pixel++, at += 3) {
			const [r, g, b] = [pixels[at], pixels[at + 1], pixels[at + 2]];
			const color = (r << 16) | (g << 8) | b;
			const slot = Math.imul(color, 0x9e3779b1) >>> (32 - CACHE_BITS);
			if (cachedColors[slot] !== color) {
				cachedColors[slot] = color;
				cachedIndices[slot] = this.findClosestRGB(r, g, b);
			}
			indices[pixel] = cachedIndices[slot];
		}
		this.indexedPixels = indices;
	}

	/** Makes room for the color that leaves a pixel as it is. */
	private keepUsedColors() {
		const { indexedPixels: indices, colorTab: all } = this;
		const uses = new Uint32Array(256);
		let hasClear = false;
		for (let pixel = 0; pixel < indices.length; pixel++) {
			if (this.stays(pixel)) hasClear = true;
			else uses[indices[pixel]]++;
		}
		const used = Array.from(uses.keys()).filter((index) => uses[index] > 0);
		let rarest = -1;
		if (hasClear && used.length === 256) {
			rarest = used.reduce((least, index) => (uses[index] < uses[least] ? index : least));
			used.splice(rarest, 1);
		}
		const next = new Uint8Array(256);
		for (const [place, index] of used.entries()) next[index] = place;
		if (rarest >= 0) {
			const apart = (index: number) =>
				[0, 1, 2].reduce(
					(sum, at) => sum + (all[index * 3 + at] - all[rarest * 3 + at]) ** 2,
					0,
				);
			next[rarest] = next[used.reduce((a, b) => (apart(b) < apart(a) ? b : a))];
		}
		this.setPalette(
			used.flatMap((index) => [all[index * 3], all[index * 3 + 1], all[index * 3 + 2]]),
			hasClear,
		);
		for (let pixel = 0; pixel < indices.length; pixel++)
			indices[pixel] = this.stays(pixel) ? this.clear : next[indices[pixel]];
	}

	override writePalette() {
		this.out.writeBytes(this.colorTab);
	}

	override writeGraphicCtrlExt() {
		this.out.writeBytes([0x21, 0xf9, 4]);
		// The next frame is drawn on top of this one.
		this.out.writeByte((1 << 2) | (this.clear >= 0 ? 1 : 0));
		this.writeShort(this.delay);
		this.out.writeByte(Math.max(0, this.clear));
		this.out.writeByte(0);
	}

	override writeImageDesc() {
		const { left, top, width, height } = this.part;
		this.out.writeByte(0x2c);
		for (const value of [left, top, width, height]) this.writeShort(value);
		// The first frame's palette is the one of the file.
		this.out.writeByte(this.firstFrame ? 0 : 0x80 | this.palSize);
	}
}

/** Encodes one frame of an animation, to be joined with the others in order. */
export function encodeGifFrame(frame: GifFrame): Uint8Array<ArrayBuffer> {
	const part = partToDraw(frame);
	const own = cutOut(frame, part);
	const encoder = new FrameEncoder(part, own);
	if (frame.index === 0) encoder.writeHeader();
	else encoder.firstFrame = false;
	encoder.setRepeat(frame.repeat);
	encoder.setDelay(frame.delay);
	encoder.addFrame(own);

	const { pages, cursor } = encoder.stream();
	const pageSize = pages[0].length;
	const bytes = new Uint8Array((pages.length - 1) * pageSize + cursor);
	for (const [i, page] of pages.entries()) {
		const start = i * pageSize;
		bytes.set(page.subarray(0, bytes.length - start), start);
	}
	return bytes;
}
