import type { ScreenPoint } from "../../ipc/cursor/linuxWaylandPointer";
import type { ScreenLine, TextBox } from "../screenText";
import { findLabel, labelAt, pointBeside, pointOnLabel } from "./labels";
import { type Edges, findLook, type Look, lookOf, type Match, matchAt } from "./looks";

// Where to click now. An app changes between two takes: buttons move, get other
// names or other colours. A target is looked for by how it looked where it was,
// then by its label, then by how it looked elsewhere. Only a place that never
// showed anything is taken as it was. Anything else is worth asking about.

type Size = { width: number; height: number };
export type NamedBox = TextBox & { text: string };

/** What a step was on in the last take, in points from the top left of what was recorded. */
export type Target = {
	/** Missing for a step that was written down, never performed. */
	at?: ScreenPoint;
	label?: string;
	box?: TextBox;
	/** Text beside it, like the name of its row. */
	near?: NamedBox;
	/** The same for a step that was written down: where that text is isn't known. */
	nearText?: string;
	/** How it looked, when that showed anything. */
	looks: Look[];
	nearLook?: Look;
	/** How large the recording was. */
	size?: Size;
};

/** What is on the recorded part of the screen now, in points from its top left. */
export type ScreenNow = {
	edges: Edges;
	/** The labels in a part of it, or in all of it. */
	read(part?: TextBox): Promise<ScreenLine[]>;
};

export type Found = {
	at: ScreenPoint;
	how: "look" | "label" | "place";
	label?: string;
	box?: TextBox;
	near?: NamedBox;
};

export type FindOptions = {
	/** The app has another language now: a new label in the old place is fine. */
	newLabels?: boolean;
};

/** The same button. "Row 8" and "Row 3" are 0.93 alike, but their worst parts only 0.46. */
const isSame = ({ score, weakest }: Match) => score >= 0.88 && weakest >= 0.6;
/** Beside the text it belongs to, an icon may also have changed a little. */
const isSimilar = ({ score, weakest }: Match) => score >= 0.7 && weakest >= 0.3;
/** Read first: a toolbar or a row is wide and low. */
const STRIP = { width: 1600, height: 220 };

const shift = <T extends ScreenPoint>(thing: T, by: ScreenPoint): T => ({
	...thing,
	x: thing.x + by.x,
	y: thing.y + by.y,
});
const minus = (a: ScreenPoint, b: ScreenPoint) => ({ x: a.x - b.x, y: a.y - b.y });
const centerOf = (box: TextBox) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const distance = (a: ScreenPoint, b: ScreenPoint) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Where a place can be in a window of another size. What is in the first or
 * last third usually keeps its distance to that side. The likeliest comes first.
 */
export function placesOf(at: ScreenPoint, before: Size, now: Size): ScreenPoint[] {
	const along = (value: number, old: number, size: number) => {
		if (Math.abs(old - size) < 1) return [value];
		const options = [value, value + size - old, (value * size) / old];
		const likely = value < old / 3 ? 0 : value > (2 * old) / 3 ? 1 : 2;
		return [options[likely], ...options.filter((_, index) => index !== likely)];
	};
	const rows = along(at.y, before.height, now.height);
	const places = rows.flatMap((y) => along(at.x, before.width, now.width).map((x) => ({ x, y })));
	return places.filter(
		(place, index) =>
			place.x >= 0 &&
			place.y >= 0 &&
			place.x < now.width &&
			place.y < now.height &&
			places.findIndex((other) => distance(other, place) < 3) === index,
	);
}

/** Tells whether a target is still in its place, looking as it did. Quick: nothing is read. */
export function findInPlace(target: Target, { edges }: ScreenNow): Found | null {
	const { at, box, near, nearLook, label, looks, size } = target;
	if (!at) return null;
	for (const place of placesOf(at, size ?? edges, edges)) {
		const by = minus(place, at);
		// In a list, the name of its row must still be beside it.
		if (
			nearLook &&
			!isSame(matchAt(nearLook, edges, nearLook.box.x + by.x, nearLook.box.y + by.y))
		)
			continue;
		for (const look of looks) {
			const match = matchAt(look, edges, look.box.x + by.x, look.box.y + by.y);
			if (!isSame(match)) continue;
			const moved = minus(match, look.box);
			return {
				at: shift(at, moved),
				how: "look",
				...(label ? { label } : {}),
				...(box ? { box: shift(box, moved) } : {}),
				...(near ? { near: shift(near, moved) } : {}),
			};
		}
	}
	return null;
}

/** What to read first to find something that is probably here. */
export const stripAround = ({ x, y }: ScreenPoint): TextBox => ({
	x: x - STRIP.width / 2,
	y: y - STRIP.height / 2,
	...STRIP,
});

const asBox = ({ x, y, width, height }: TextBox): TextBox => ({ x, y, width, height });

function onLabel(target: Target, found: NamedBox): Found {
	const { at, box, near } = target;
	return {
		at: at && box ? pointOnLabel(at, box, found) : centerOf(found),
		how: "label",
		label: found.text,
		box: asBox(found),
		...(near && box ? { near: shift(near, minus(centerOf(found), centerOf(box))) } : {}),
	};
}

/** Finds its label again: around its place first, and then anywhere. */
async function findByLabel(target: Target, screen: ScreenNow, place?: ScreenPoint) {
	const { at, label, box, near, nearText } = target;
	if (!label) return null;
	const by = at && place ? minus(place, at) : { x: 0, y: 0 };
	const query = {
		text: label,
		...(box ? { box: shift(box, by) } : {}),
		...(near ? { near: shift(near, by) } : {}),
		...(nearText ? { nearText } : {}),
	};
	/** What is beside it now belongs to the new take. */
	const withNear = (found: Found | null, lines: readonly ScreenLine[]): Found | null => {
		const beside =
			nearText && found?.box && findLabel(lines, { text: nearText, box: found.box });
		return beside && found ? { ...found, near: beside } : found;
	};
	const says = (lines: readonly ScreenLine[], text: string) =>
		findLabel(lines, { text }) !== null;
	if (place) {
		const lines = await screen.read(stripAround(place));
		const found = findLabel(lines, query);
		const isHere = found && query.box && distance(centerOf(found), centerOf(query.box)) < 6;
		const beside = near?.text ?? nearText;
		if (found && (isHere || !beside || says(lines, beside)))
			return withNear(onLabel(target, found), lines);
	}
	const lines = await screen.read();
	const found = findLabel(lines, query) ?? findLabel(lines, { ...query, almost: true });
	return found && withNear(onLabel(target, found), lines);
}

/** Finds something without a label by how it looked, in its row or anywhere. */
async function findByLook(target: Target, screen: ScreenNow, place: ScreenPoint) {
	const { at, near, looks, label, box } = target;
	const { edges } = screen;
	if (!at || !looks.length) return null;
	const by = minus(place, at);
	const found = (look: Look, match: Match): Found => ({
		at: shift(at, minus(match, look.box)),
		how: "look",
		...(label ? { label } : {}),
		...(box ? { box: shift(box, minus(match, look.box)) } : {}),
	});
	const row = near && pointBeside(await screen.read(), place, shift(near, by));
	if (row) {
		const nearby = looks.map((look) => {
			const corner = shift(look.box, minus(row, at));
			return { look, match: matchAt(look, edges, corner.x, corner.y, { x: 60, y: 14 }) };
		});
		nearby.sort((a, b) => b.match.score - a.match.score);
		if (isSimilar(nearby[0].match)) return found(nearby[0].look, nearby[0].match);
	}
	for (const look of looks) {
		const matches = (await findLook(look, edges, 0.85)).filter(isSame);
		// Without the name of its row, one of many bins could be any of them.
		if (!matches.length || (near && !row && matches.length > 1)) continue;
		const corner = shift(look.box, by);
		matches.sort((a, b) => distance(a, corner) - distance(b, corner));
		return found(look, matches[0]);
	}
	return null;
}

/** Looks for a target everywhere and by everything known about it. Reading the screen takes a while. */
export async function findTarget(
	target: Target,
	screen: ScreenNow,
	{ newLabels = false }: FindOptions = {},
): Promise<Found | null> {
	const here = findInPlace(target, screen);
	if (here) return here;
	const { at, near, looks, size } = target;
	const place = at && placesOf(at, size ?? screen.edges, screen.edges)[0];
	const byLabel = await findByLabel(target, screen, place);
	if (byLabel) return byLabel;
	if (!at || !place) return null;
	const byLook = await findByLook(target, screen, place);
	if (byLook) return byLook;
	if (target.label && newLabels) {
		const now = labelAt(await screen.read(stripAround(place)), place);
		if (now) return { at: place, how: "place", label: now.text, box: asBox(now) };
	}
	if (target.label || looks.length) return null;
	// An empty spot, like the middle of a drawing.
	const beside = near && pointBeside(await screen.read(), place, shift(near, minus(place, at)));
	return { at: beside ?? place, how: "place" };
}

/** A place that someone chose, with the label that is there now. */
export async function placeAt(at: ScreenPoint, screen: ScreenNow): Promise<Found> {
	const label = labelAt(await screen.read(stripAround(at)), at);
	return { at, how: "place", ...(label ? { label: label.text, box: asBox(label) } : {}) };
}

/** What was found once, to find it again. */
export function targetFrom({ at, label, box }: Found, { edges }: ScreenNow): Target {
	const look = lookOf(edges, at, box);
	return {
		at,
		...(label ? { label } : {}),
		...(box ? { box } : {}),
		looks: look ? [look] : [],
		size: { width: edges.width, height: edges.height },
	};
}

/** A target that has another name now, so that it doesn't look as it did. */
export const withName = ({ at, near, nearText, size }: Target, label: string): Target => ({
	label,
	looks: [],
	...(at && size ? { at, size } : {}),
	...(near ? { near } : {}),
	...(nearText ? { nearText } : {}),
});
