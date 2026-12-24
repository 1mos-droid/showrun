import type { AgentStepBox } from "../../../src/shared/agentSteps";
import type { TextBox } from "../screenText";
import type { GrayPicture } from "./videoPictures";

// Where typed text showed up. A step knows what was typed, but only the picture
// tells which field it went to: a dialog can choose one by itself, and a
// shortcut can open one. The camera and the guide look there.

/** A point has to change this much to count: more than video compression changes it. */
const NOTICEABLE = 14;
/** Pictures are compared in squares of this size, in desktop points. */
const SQUARE = 6;
/** So many points of a square have to change. */
const SHARE = 0.1;
/** Changes this many squares apart belong together: the letters and words of a line. */
const APART = { across: 4, down: 1 };
/** Text with more letters than this can take several lines. They belong together, too. */
const LONG = { letters: 30, down: 3 };
/** How high a line of text is, in desktop points. */
const LINE = { least: 7, most: 80 };
/** A field is this much higher than its text, above and below, in desktop points. */
const AROUND_TEXT = 14;
/** When more than this changed, something else than typing did it. */
const MOST_CHANGED = 0.25;

/** The areas in which two pictures differ. */
function changedAreas(
	before: GrayPicture,
	after: GrayPicture,
	scale: number,
	apartDown = APART.down,
): TextBox[] {
	const { width, height } = after;
	const size = Math.max(2, Math.round(SQUARE * scale));
	const across = Math.ceil(width / size);
	const down = Math.ceil(height / size);
	const counts = new Uint16Array(across * down);
	for (let y = 0; y < height; y++) {
		const row = Math.floor(y / size) * across;
		for (let x = 0, at = y * width; x < width; x++, at++) {
			const by = after.luma[at] - before.luma[at];
			if (by > NOTICEABLE || by < -NOTICEABLE) counts[row + Math.floor(x / size)]++;
		}
	}
	const enough = SHARE * size * size;
	const areas: TextBox[] = [];
	for (let first = 0; first < counts.length; first++) {
		if (counts[first] < enough) continue;
		counts[first] = 0;
		const together = [first];
		let [left, top, right, bottom] = [across, down, 0, 0];
		for (const square of together) {
			const x = square % across;
			const y = Math.floor(square / across);
			left = Math.min(left, x);
			top = Math.min(top, y);
			right = Math.max(right, x + 1);
			bottom = Math.max(bottom, y + 1);
			for (let j = Math.max(0, y - apartDown); j <= Math.min(down - 1, y + apartDown); j++)
				for (
					let i = Math.max(0, x - APART.across);
					i <= Math.min(across - 1, x + APART.across);
					i++
				) {
					const next = j * across + i;
					if (counts[next] < enough) continue;
					counts[next] = 0;
					together.push(next);
				}
		}
		const [x, y] = [left * size, top * size];
		areas.push({
			x,
			y,
			width: Math.min(width, right * size) - x,
			height: Math.min(height, bottom * size) - y,
		});
	}
	return areas;
}

/** Whether two boxes are in the same line, as far as their height goes. */
function inOneLine(a: TextBox, b: TextBox): boolean {
	const shared = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
	return shared > 0.5 * Math.min(a.height, b.height);
}

/** Letters come one after the other, in the same line. What an app shows because of them doesn't. */
const goesOn = (first: TextBox, more: TextBox) =>
	inOneLine(first, more) &&
	more.x + more.width > first.x &&
	more.x < first.x + first.width + 2 * first.height &&
	// Something that only changes again does so where it was.
	(more.x > first.x + 0.2 * first.width || more.x + more.width < first.x + 0.8 * first.width);

export type Typing = {
	/** Before the first letter, somewhere in the middle, and after the last one. */
	pictures: readonly [GrayPicture, GrayPicture, GrayPicture];
	/** How long the text is, if that is known. */
	letters?: number;
	/** What was clicked last, as fractions of the picture. */
	clicked?: { cx: number; cy: number };
	/** Pixels in a desktop point. */
	scale: number;
};

/** Around the typed text, as fractions of the picture. Nothing when it can't be told. */
export function findTypedPlace({
	pictures,
	letters = 0,
	clicked,
	scale,
}: Typing): AgentStepBox | undefined {
	const [before, middle, after] = pictures;
	const { width, height } = after;
	const areas = changedAreas(
		before,
		after,
		scale,
		letters > LONG.letters ? LONG.down : APART.down,
	);
	const place = (area: TextBox): AgentStepBox => ({
		x: area.x / width,
		y: area.y / height,
		width: area.width / width,
		height: area.height / height,
	});
	const isSmall = (area: TextBox) => area.width * area.height <= MOST_CHANGED * width * height;
	// Several lines of text are one area.
	if (areas.length === 1) return isSmall(areas[0]) ? place(areas[0]) : undefined;

	const lines = areas.filter(
		(area) =>
			area.height >= LINE.least * scale &&
			area.height <= LINE.most * scale &&
			area.width >= area.height / 2,
	);
	if (clicked) {
		// Mostly someone clicks a field and types into it.
		const [x, y] = [clicked.cx * width, clicked.cy * height];
		const away = (area: TextBox) => Math.max(area.x - x, x - (area.x + area.width), 0);
		const beside = lines
			.filter(
				(area) =>
					y > area.y - AROUND_TEXT * scale &&
					y < area.y + area.height + AROUND_TEXT * scale,
			)
			.sort((a, b) => away(a) - away(b));
		if (beside.length) return place(beside[0]);
	}
	const first = changedAreas(before, middle, scale);
	const more = changedAreas(middle, after, scale);
	const typed = lines.filter((line) =>
		first.some((start) => inOneLine(line, start) && more.some((rest) => goesOn(start, rest))),
	);
	const found = typed.length ? typed : lines;
	return found.length === 1 ? place(found[0]) : undefined;
}
