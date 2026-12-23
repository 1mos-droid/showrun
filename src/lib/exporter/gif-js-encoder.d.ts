/** The encoder that gif.js runs in its own worker. Its published types only cover that wrapper. */
declare module "gif.js/src/GIFEncoder.js" {
	export default class GIFEncoder {
		constructor(width: number, height: number);
		width: number;
		height: number;
		/** False for all frames except the one that also writes the file's settings. */
		firstFrame: boolean;
		/** RGB of the current frame. */
		pixels: Uint8Array<ArrayBuffer>;
		/** RGB of the current frame's palette. */
		colorTab: number[];
		indexedPixels: Uint8Array;
		writeHeader(): void;
		setRepeat(repeat: number): void;
		setDelay(milliseconds: number): void;
		setDither(kernel: string): void;
		addFrame(rgba: Uint8ClampedArray): void;
		ditherPixels(kernel: string, serpentine: boolean): void;
		findClosestRGB(r: number, g: number, b: number): number;
		/** All pages have the same size, and the last one is filled up to the cursor. */
		stream(): { pages: Uint8Array[]; cursor: number };
	}
}
