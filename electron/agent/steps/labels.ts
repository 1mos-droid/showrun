import type { ScreenPoint } from "../../ipc/cursor/linuxWaylandPointer";
import { findText, normalizeText, type ScreenLine, type TextBox } from "../screenText";

// Which label a click was on, and where that label is now. Both sides read the
// screen the same way, so a word that is misread comes out misread both times
// and still matches. Lines must be split into labels first (splitLabels).

/** A button's text sits in the middle of it, so a click can land this many text heights away. */
const REACH = { x: 2.2, y: 1.1 };

type Label = TextBox & { text: string };

const centerOf = (box: TextBox) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

const distance = (a: ScreenPoint, b: ScreenPoint) => Math.hypot(a.x - b.x, a.y - b.y);

/** The one with the lowest cost. */
function best<T>(list: readonly T[], cost: (item: T) => number): T | undefined {
	let found: { item: T; cost: number } | undefined;
	for (const item of list) {
		const itemCost = cost(item);
		if (!found || itemCost < found.cost) found = { item, cost: itemCost };
	}
	return found?.item;
}

/** The label a click was on, or null for an icon, a picture or an empty place. */
export function labelAt(lines: readonly ScreenLine[], point: ScreenPoint): ScreenLine | null {
	const away = (line: ScreenLine) => ({
		x: Math.max(line.x - point.x, 0, point.x - (line.x + line.width)),
		y: Math.max(line.y - point.y, 0, point.y - (line.y + line.height)),
	});
	const reached = lines.filter((line) => {
		const { x, y } = away(line);
		const near = x <= REACH.x * line.height && y <= REACH.y * line.height;
		return near && normalizeText(line.text) !== "";
	});
	return best(reached, (line) => Math.hypot(away(line).x, away(line).y)) ?? null;
}

/**
 * Text that tells a label apart from others that say the same, like the name
 * of a row for its "Open" link: the closest one on its row, to the left if
 * there is one, or else the closest above. Only text that is there once helps.
 */
export function neighbourOf(lines: readonly ScreenLine[], label: Label): ScreenLine | undefined {
	const own = centerOf(label);
	const seen = new Map<string, number>();
	for (const line of lines) {
		const text = normalizeText(line.text);
		seen.set(text, (seen.get(text) ?? 0) + 1);
	}
	const others = lines.filter((line) => {
		const text = normalizeText(line.text);
		// Alone, one or two characters are often a misread icon.
		return text.length > 2 && seen.get(text) === 1 && text !== normalizeText(label.text);
	});
	const closest = (list: ScreenLine[]) => best(list, (line) => distance(centerOf(line), own));
	const row = others.filter((line) => Math.abs(centerOf(line).y - own.y) < 0.8 * label.height);
	return (
		closest(row.filter((line) => centerOf(line).x < own.x)) ??
		closest(row) ??
		closest(others.filter((line) => centerOf(line).y < own.y))
	);
}

/** The same for a place without a label of its own, like an icon in a row. */
export const neighbourOfPoint = (lines: readonly ScreenLine[], { x, y }: ScreenPoint) =>
	neighbourOf(lines, { x: x - 8, y: y - 8, width: 16, height: 16, text: "" });

/** A few letters apart, as when one is misread or a label gets an "s". Never another number. */
function almostSame(a: string, b: string): boolean {
	const shorter = Math.min(a.length, b.length);
	const allowed = Math.max(1, Math.floor(shorter / 8));
	if (shorter < 5 || Math.abs(a.length - b.length) > allowed) return false;
	if (a.replace(/\D/g, "") !== b.replace(/\D/g, "")) return false;
	let row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const next = [i];
		for (let j = 1; j <= b.length; j++)
			next[j] = Math.min(
				next[j - 1] + 1,
				row[j] + 1,
				row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
			);
		row = next;
	}
	return row[b.length] <= allowed;
}

/** What to look for, and where it was, in the coordinates of the lines. */
export type LabelQuery = {
	text: string;
	box?: TextBox;
	near?: Label;
	/** Text on its row, when nobody knows where exactly. */
	nearText?: string;
	/** Also accept a label that is a few letters off. */
	almost?: boolean;
};

/**
 * Finds a label again. Of several that say the same it takes the one that is
 * still in the same place beside its neighbour, or else the one closest to
 * where it was.
 */
export function findLabel(
	lines: readonly ScreenLine[],
	{ text, box, near, nearText, almost }: LabelQuery,
): Label | null {
	if (!normalizeText(text)) return null;
	const saying = (words: string): Label[] => {
		const found = findText([...lines], words).filter((match) => match.exact);
		// A button that says just this beats a sentence with these words in it.
		const whole = found.filter((match) => match.whole);
		if (found.length || !almost) return whole.length ? whole : found;
		return lines.filter((line) => almostSame(normalizeText(line.text), normalizeText(words)));
	};
	const matches = saying(text);
	const pick = () => {
		if (nearText && !near) {
			const names = saying(nearText);
			if (!names.length) return null;
			return best(matches, (match) =>
				Math.min(
					...names.map((line) => {
						const { x, y } = apart(line, match);
						return Math.abs(x) + 10 * Math.abs(y);
					}),
				),
			);
		}
		if (!box) return matches[0];
		const beside = near ? lines.filter((line) => sameText(line, near)) : [];
		if (near && beside.length) {
			const { x, y } = apart(near, box);
			// A row that got wider moves its button sideways, never to another row.
			return best(matches, (match) =>
				Math.min(
					...beside.map((line) => {
						const now = apart(line, match);
						return Math.abs(now.x - x) + 10 * Math.abs(now.y - y);
					}),
				),
			);
		}
		return best(matches, (match) => distance(centerOf(match), centerOf(box)));
	};
	const match = pick();
	if (!match) return null;
	const { x, y, width, height } = match;
	return { x, y, width, height, text: match.text };
}

const sameText = (a: Label, b: Label) => normalizeText(a.text) === normalizeText(b.text);

const apart = (from: TextBox, to: TextBox) => ({
	x: centerOf(to).x - centerOf(from).x,
	y: centerOf(to).y - centerOf(from).y,
});

/** Where a value on an old stretch falls on the new one; outside it, just as far from the edge. */
function along(value: number, start: number, size: number, newStart: number, newSize: number) {
	if (value < start) return newStart - (start - value);
	if (value > start + size) return newStart + newSize + (value - start - size);
	return newStart + (size ? (value - start) / size : 0.5) * newSize;
}

/**
 * The point to click now that a label has moved: the same spot on it, or for a
 * checkbox or an icon next to it, just as far from its edge.
 */
export function pointOnLabel(at: ScreenPoint, box: TextBox, now: TextBox): ScreenPoint {
	return {
		x: along(at.x, box.x, box.width, now.x, now.width),
		y: along(at.y, box.y, box.height, now.y, now.height),
	};
}

/**
 * Where a place without a label probably is now, from the text beside it. What
 * is far from that text, like the icon at the end of a row, only moves up or
 * down with it.
 */
export function pointBeside(
	lines: readonly ScreenLine[],
	at: ScreenPoint,
	near: Label,
): ScreenPoint | null {
	const now = findLabel(lines, { text: near.text, box: near });
	if (!now) return null;
	const moved = pointOnLabel(at, near, now);
	const gap = Math.max(near.x - at.x, at.x - (near.x + near.width));
	return { x: gap > 3 * near.height ? at.x : moved.x, y: moved.y };
}
