import { OCR_UPSCALE, prepareLuma } from "../ocrImage";
import {
	parseTesseractTsv,
	type ScreenLine,
	splitLabels,
	type TesseractRunner,
	type TextBox,
} from "../screenText";
import type { GrayPicture } from "./videoPictures";

type Size = { width: number; height: number };

/** Part of a picture, and where it was in it. */
export type Strip = GrayPicture & { x: number; y: number; whole: Size };

/** Copies a part of a picture's values: a box of whole pixels inside it. */
export function cut<T extends Uint8Array | Int16Array>(values: T, wide: number, box: TextBox): T {
	const part = values.slice(0, box.width * box.height) as T;
	for (let y = 0; y < box.height; y++) {
		const from = (box.y + y) * wide + box.x;
		part.set(values.subarray(from, from + box.width), y * box.width);
	}
	return part;
}

/** A box in whole pixels, as far as it lies in the picture. */
export function inside(picture: Size, box: TextBox): TextBox {
	const x = Math.max(0, Math.round(box.x));
	const y = Math.max(0, Math.round(box.y));
	return {
		x,
		y,
		width: Math.max(0, Math.min(picture.width, Math.round(box.x + box.width)) - x),
		height: Math.max(0, Math.min(picture.height, Math.round(box.y + box.height)) - y),
	};
}

export function cutStrip(picture: GrayPicture, box: TextBox): Strip {
	const { x, y, width, height } = inside(picture, box);
	const { width: wide, height: high } = picture;
	return {
		luma: cut(picture.luma, wide, { x, y, width, height }),
		width,
		height,
		x,
		y,
		whole: { width: wide, height: high },
	};
}

/** A box of this size around a point, moved into the picture where it would reach over its edge. */
export function boxAround(whole: Size, at: { x: number; y: number }, size: Size): TextBox {
	const width = Math.min(whole.width, Math.round(size.width));
	const height = Math.min(whole.height, Math.round(size.height));
	const start = (value: number, all: number, part: number) =>
		Math.min(all - part, Math.max(0, Math.round(value - part / 2)));
	return {
		x: start(at.x, whole.width, width),
		y: start(at.y, whole.height, height),
		width,
		height,
	};
}

/** The labels in a strip, in the pixels of the whole picture. */
export async function readStrip(
	strip: Strip,
	ocr: TesseractRunner,
	enlarged: 1 | typeof OCR_UPSCALE = OCR_UPSCALE,
): Promise<ScreenLine[]> {
	const image = await prepareLuma(strip.luma, strip.width, strip.height, enlarged);
	const place = <T extends TextBox>(box: T): T => ({
		...box,
		x: strip.x + box.x / enlarged,
		y: strip.y + box.y / enlarged,
		width: box.width / enlarged,
		height: box.height / enlarged,
	});
	return splitLabels(parseTesseractTsv(await ocr(image)))
		.map((line) => ({ ...place(line), words: line.words.map(place) }))
		.filter((line) => {
			// Text cut in half by the strip's edge reads as nonsense.
			const above = strip.y > 0 && line.y <= strip.y + 1;
			const below =
				strip.y + strip.height < strip.whole.height &&
				line.y + line.height >= strip.y + strip.height - 1;
			return !above && !below;
		});
}
