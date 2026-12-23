import GIFEncoder from "gif.js/src/GIFEncoder.js";

export interface GifFrame {
	/** The first frame also writes the header and the loop setting of the file. */
	index: number;
	width: number;
	height: number;
	delay: number;
	repeat: number;
	data: Uint8ClampedArray;
}

// gif.js assigns these without declaring them, which throws in a module unless they exist.
Object.assign(globalThis, { n_bits: 0, remaining: 0, curPixel: 0 });

const CACHE_BITS = 14;

/**
 * gif.js searches the palette again for each pixel, which takes most of the time of an export.
 * Few colors are new, so this remembers the last ones. The result is the same.
 */
class FrameEncoder extends GIFEncoder {
	/** Floyd-Steinberg: spreads the error of each pixel over its next neighbors. */
	override ditherPixels() {
		const { width, height, colorTab: palette } = this;
		const pixels = new Uint8ClampedArray(this.pixels.buffer);
		const stride = width * 3;
		const indices = new Uint8Array(width * height);
		const cachedColors = new Int32Array(1 << CACHE_BITS).fill(-1);
		const cachedIndices = new Uint8Array(1 << CACHE_BITS);

		let at = 0;
		let pixel = 0;
		for (let y = 0; y < height; y++) {
			const hasBelow = y + 1 < height;
			for (let x = 0; x < width; x++) {
				const r = pixels[at];
				const g = pixels[at + 1];
				const b = pixels[at + 2];
				const color = (r << 16) | (g << 8) | b;
				const slot = Math.imul(color, 0x9e3779b1) >>> (32 - CACHE_BITS);
				if (cachedColors[slot] !== color) {
					cachedColors[slot] = color;
					cachedIndices[slot] = this.findClosestRGB(r, g, b);
				}
				const index = cachedIndices[slot];
				indices[pixel++] = index;

				const hasRight = x + 1 < width;
				for (let channel = 0; channel < 3; channel++) {
					const error = pixels[at] - palette[index * 3 + channel];
					if (error !== 0) {
						if (hasRight) pixels[at + 3] += (error * 7) >> 4;
						if (hasBelow) {
							const below = at + stride;
							if (x > 0) pixels[below - 3] += (error * 3) >> 4;
							pixels[below] += (error * 5) >> 4;
							if (hasRight) pixels[below + 3] += error >> 4;
						}
					}
					at++;
				}
			}
		}
		this.indexedPixels = indices;
	}
}

/** Encodes one frame of an animation, to be joined with the others in order. */
export function encodeGifFrame({
	index,
	width,
	height,
	delay,
	repeat,
	data,
}: GifFrame): Uint8Array<ArrayBuffer> {
	const encoder = new FrameEncoder(width, height);
	if (index === 0) encoder.writeHeader();
	else encoder.firstFrame = false;
	encoder.setRepeat(repeat);
	encoder.setDelay(delay);
	encoder.setDither("FloydSteinberg");
	encoder.addFrame(data);

	const { pages, cursor } = encoder.stream();
	const pageSize = pages[0].length;
	const bytes = new Uint8Array((pages.length - 1) * pageSize + cursor);
	for (const [i, page] of pages.entries()) {
		const start = i * pageSize;
		bytes.set(page.subarray(0, bytes.length - start), start);
	}
	return bytes;
}
