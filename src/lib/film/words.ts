import type { Picture } from "./painter";

// Breaks large type into lines, so that each word can move on its own.

export type Word = {
	text: string;
	isAccent: boolean;
	/** From the middle of the whole block, in points, to the middle of the word's picture. */
	x: number;
	y: number;
	width: number;
	height: number;
	/** Counts the lines from the top. */
	line: number;
};
export type Block = { words: Word[]; size: number; width: number; height: number };
export type LaidWord = Word & { picture: Picture };
export type LaidBlock = Omit<Block, "words"> & { words: LaidWord[] };

const LINE = 1.02;
/** Room for what hangs over, as a share of the type's size. */
const AIR = 0.28;

/** Gives the width of a text at a size. */
export type Measure = (text: string, size: number) => number;

export type Shape = {
	width: number;
	height: number;
	/** The largest type. */
	size: number;
	align: "left" | "center";
};

/** "A *good* day" as words. An accent can go over several of them. */
export function splitWords(text: string): { text: string; isAccent: boolean }[] {
	let isAccent = false;
	return (
		text
			.trim()
			// As it is set in print.
			.replace(/(\w)'/g, "$1’")
			.split(/\s+/)
			.filter(Boolean)
			.flatMap((raw) => {
				const starts = raw.startsWith("*");
				if (starts) isAccent = true;
				const word = { text: raw.replace(/\*/g, ""), isAccent };
				if (raw.lastIndexOf("*") > (starts ? 0 : -1)) isAccent = false;
				return word.text ? [word] : [];
			})
	);
}

function breakLines(widths: number[], space: number, most: number): number[][] {
	const lines: number[][] = [[]];
	let used = 0;
	for (const [index, width] of widths.entries()) {
		const line = lines[lines.length - 1];
		if (line.length && used + space + width > most) {
			lines.push([index]);
			used = width;
		} else {
			used += (line.length ? space : 0) + width;
			line.push(index);
		}
	}
	return lines;
}

/** The largest type that fits. Lines come out about as long as each other. */
export function layWords(text: string, shape: Shape, measure: Measure): Block {
	const words = splitWords(text);
	for (let size = shape.size; ; size *= 0.94) {
		const widths = words.map((word) => measure(word.text, size));
		const space = measure(" ", size);
		const length = (line: number[]) =>
			line.reduce((sum, index) => sum + widths[index], (line.length - 1) * space);
		let lines = breakLines(widths, space, shape.width);
		const height = lines.length * size * LINE;
		const isSmall = size < 20;
		if (!isSmall && (height > shape.height || Math.max(...widths, 0) > shape.width)) continue;
		// Narrower as long as that takes no further line, so that no word is left alone.
		for (let most = shape.width; most > shape.width * 0.3; most *= 0.96) {
			const narrower = breakLines(widths, space, most);
			if (narrower.length > lines.length) break;
			lines = narrower;
		}
		const width = Math.max(0, ...lines.map(length));
		return {
			size,
			width,
			height,
			words: lines.flatMap((line, row) => {
				let left = shape.align === "left" ? -width / 2 : -length(line) / 2;
				return line.map((index) => {
					const x = left + widths[index] / 2;
					left += widths[index] + space;
					return {
						...words[index],
						x,
						y: (row - (lines.length - 1) / 2) * size * LINE,
						width: widths[index] + size * AIR * 2,
						height: size * (1 + AIR * 2),
						line: row,
					};
				});
			}),
		};
	}
}

const FONT = '"Geist Film", "Geist", sans-serif';

export const setType = (
	context: OffscreenCanvasRenderingContext2D,
	size: number,
	weight: number,
) => {
	context.font = `${weight} ${size}px ${FONT}`;
	context.letterSpacing = `${-0.045 * size}px`;
	context.fontKerning = "normal";
};

/** Draws each word, as a shape that takes its colour later. */
export function drawWords(
	text: string,
	shape: Shape,
	weight: number,
	pixels: number,
	load: (canvas: OffscreenCanvas) => Picture,
): LaidBlock {
	const ruler = new OffscreenCanvas(1, 1).getContext("2d");
	if (!ruler) throw new Error("This computer can't draw text.");
	const measure: Measure = (part, size) => {
		setType(ruler, size, weight);
		return ruler.measureText(part).width;
	};
	const block = layWords(text, shape, measure);
	return {
		...block,
		words: block.words.map((word) => {
			const canvas = new OffscreenCanvas(
				Math.ceil(word.width * pixels),
				Math.ceil(word.height * pixels),
			);
			const context = canvas.getContext("2d");
			if (!context) throw new Error("This computer can't draw text.");
			context.scale(pixels, pixels);
			setType(context, block.size, weight);
			context.textBaseline = "alphabetic";
			context.fillStyle = "#fff";
			context.fillText(word.text, block.size * AIR, block.size * (AIR + 0.855));
			return { ...word, picture: load(canvas) };
		}),
	};
}
