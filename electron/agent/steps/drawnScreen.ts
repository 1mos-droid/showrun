import type { ScreenLine, TextBox } from "../screenText";
import type { GrayPicture } from "./videoPictures";

// For tests: draws a simple app window, and "reads" it without OCR.

export type Drawn = {
	labels?: { text: string; x: number; y: number }[];
	/** Each name is another icon. */
	icons?: { name: string; x: number; y: number }[];
	dark?: boolean;
	width?: number;
	height?: number;
};

const LETTER = { width: 9, height: 14 };
export const ICON = 18;

export const boxOf = ({ text, x, y }: { text: string; x: number; y: number }): TextBox => ({
	x,
	y,
	width: text.length * LETTER.width,
	height: LETTER.height,
});

/** Always the same strokes for the same name, and others for another one. */
function strokes(name: string, count: number, size: { width: number; height: number }) {
	let seed = 7;
	for (const letter of name) seed = (seed * 31 + letter.charCodeAt(0)) % 100_003;
	const next = (below: number) => {
		seed = (seed * 1103 + 12_345) % 100_003;
		return seed % below;
	};
	return Array.from({ length: count }, (_, index) => {
		const wide = index % 2 === 0;
		const width = wide ? 4 + next(size.width - 5) : 2;
		const height = wide ? 2 : 4 + next(size.height - 5);
		return {
			x: next(size.width - width + 1),
			y: next(size.height - height + 1),
			width,
			height,
		};
	});
}

export function paint({ labels = [], icons = [], dark, width = 640, height = 400 }: Drawn) {
	const [paper, ink] = dark ? [24, 230] : [250, 30];
	const luma = new Uint8Array(width * height).fill(paper);
	const fill = (box: TextBox) => {
		for (let y = Math.max(0, box.y); y < Math.min(height, box.y + box.height); y++)
			for (let x = Math.max(0, box.x); x < Math.min(width, box.x + box.width); x++)
				luma[y * width + x] = ink;
	};
	const draw = (name: string, count: number, at: TextBox) => {
		for (const stroke of strokes(name, count, at))
			fill({ ...stroke, x: at.x + stroke.x, y: at.y + stroke.y });
	};
	for (const label of labels)
		[...label.text].forEach((letter, index) => {
			const x = label.x + index * LETTER.width;
			if (letter !== " ") draw(letter, 3, { x, y: label.y, width: 7, height: LETTER.height });
		});
	for (const { name, x, y } of icons) draw(name, 6, { x, y, width: ICON, height: ICON });
	return { luma, width, height } satisfies GrayPicture;
}

/** The labels in a part of it. */
export function readDrawn({ labels = [] }: Drawn, part?: TextBox): ScreenLine[] {
	return labels.flatMap((label) => {
		const box = boxOf(label);
		const isInside =
			!part ||
			(box.x >= part.x &&
				box.y >= part.y &&
				box.x + box.width <= part.x + part.width &&
				box.y + box.height <= part.y + part.height);
		if (!isInside) return [];
		let start = 0;
		const words = label.text.split(" ").map((text) => {
			const x = box.x + start * LETTER.width;
			start += text.length + 1;
			return { ...box, text, x, width: text.length * LETTER.width };
		});
		return [{ ...box, text: label.text, confidence: 90, words }];
	});
}
