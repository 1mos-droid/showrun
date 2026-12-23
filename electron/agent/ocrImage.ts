// Tesseract reads dark text on a light background best, at roughly twice
// the size most interface text is drawn. Dark themes and small labels are
// what desktop apps mostly show, so screenshots are prepared first.

/** Scale applied before reading text; boxes are divided by it afterwards. */
export const OCR_UPSCALE = 2;

/**
 * Turns a BGRA bitmap into a grayscale PGM file, inverted when the image is
 * mostly dark. PGM is not compressed: compressing a PNG only for Tesseract to
 * unpack it kept the main thread busy for most of the preparation.
 */
export function toOcrPgm(bitmap: Buffer, width: number, height: number): Buffer {
	const header = Buffer.from(`P5\n${width} ${height}\n255\n`);
	const pgm = Buffer.alloc(header.length + width * height);
	header.copy(pgm);
	const gray = pgm.subarray(header.length);
	let total = 0;
	for (let i = 0; i < gray.length; i++) {
		const o = i * 4;
		// Rec. 601 luma from B, G, R.
		const luma = Math.round(0.114 * bitmap[o] + 0.587 * bitmap[o + 1] + 0.299 * bitmap[o + 2]);
		gray[i] = luma;
		total += luma;
	}
	if (total / gray.length < 128) {
		for (let i = 0; i < gray.length; i++) gray[i] = 255 - gray[i];
	}
	return pgm;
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
		const image = toOcrPgm(large.toBitmap(), size.width, size.height);
		return { image, scale: OCR_UPSCALE };
	} catch {
		return { image: png, scale: 1 };
	}
}
