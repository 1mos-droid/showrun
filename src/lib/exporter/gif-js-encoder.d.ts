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
		/** Bits for one color of the palette. */
		colorDepth: number;
		/** The same less one, which is how the file has it. */
		palSize: number;
		/** In hundredths of a second. */
		delay: number;
		out: { writeByte(value: number): void; writeBytes(values: ArrayLike<number>): void };
		indexedPixels: Uint8Array;
		writeHeader(): void;
		setRepeat(repeat: number): void;
		setDelay(milliseconds: number): void;
		setDither(kernel: string): void;
		addFrame(rgba: Uint8ClampedArray): void;
		/** Makes the palette and finds the place of each pixel's color in it. */
		analyzePixels(): void;
		indexPixels(): void;
		writeShort(value: number): void;
		writePalette(): void;
		writeGraphicCtrlExt(): void;
		writeImageDesc(): void;
		findClosestRGB(r: number, g: number, b: number): number;
		/** All pages have the same size, and the last one is filled up to the cursor. */
		stream(): { pages: Uint8Array[]; cursor: number };
	}
}
