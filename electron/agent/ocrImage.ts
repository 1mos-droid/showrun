// Tesseract reads dark text on a light background best, at roughly twice
// the size most interface text is drawn. Dark themes and small labels are
// what desktop apps mostly show, so screenshots are prepared first.

/** Scale applied before reading text; boxes are divided by it afterwards. */
export const OCR_UPSCALE = 2;

/**
 * Turns a BGRA bitmap into grayscale, inverted when the image is mostly
 * dark, in place. Returns whether it inverted.
 */
export function prepareOcrBitmap(bitmap: Buffer): boolean {
	const pixels = Math.floor(bitmap.length / 4);
	if (pixels === 0) return false;
	let total = 0;
	for (let i = 0; i < pixels; i++) {
		const o = i * 4;
		// Rec. 601 luma from B, G, R.
		const luma = Math.round(0.114 * bitmap[o] + 0.587 * bitmap[o + 1] + 0.299 * bitmap[o + 2]);
		bitmap[o] = bitmap[o + 1] = bitmap[o + 2] = luma;
		total += luma;
	}
	const invert = total / pixels < 128;
	if (invert) {
		for (let i = 0; i < pixels; i++) {
			const o = i * 4;
			const value = 255 - bitmap[o];
			bitmap[o] = bitmap[o + 1] = bitmap[o + 2] = value;
		}
	}
	return invert;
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
		const { width, height } = source.getSize();
		if (!width || !height) return { image: png, scale: 1 };
		const large = source.resize({
			width: width * OCR_UPSCALE,
			height: height * OCR_UPSCALE,
			quality: "best",
		});
		const size = large.getSize();
		const bitmap = large.toBitmap();
		prepareOcrBitmap(bitmap);
		const image = nativeImage.createFromBitmap(bitmap, size).toPNG();
		return { image, scale: OCR_UPSCALE };
	} catch {
		return { image: png, scale: 1 };
	}
}
