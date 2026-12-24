import type { ScreenPoint } from "../../ipc/cursor/linuxWaylandPointer";
import { normalizeText, type ScreenLine, type TextBox } from "../screenText";
import { placesOf, type ScreenNow, type Target } from "./findTarget";
import { findLabel, labelAt } from "./labels";
import type { OldTake } from "./oldTake";

// A button that is gone often only got another name. That name wasn't on the
// screen in the last take, and it is in the old place or has a word in common
// with the old one. It is only a guess, so someone is asked about it.

type Size = { width: number; height: number };

/** With less in common than this, it is a coincidence. */
const LEAST_SHARED = 0.25;

const wordsOf = (text: string) => new Set(normalizeText(text).split(" ").filter(Boolean));

/** The share of the words that two labels have in common. */
function sharedWords(a: string, b: string): number {
	const [first, second] = [wordsOf(a), wordsOf(b)];
	const shared = [...first].filter((word) => second.has(word)).length;
	return shared / Math.max(first.size, second.size, 1);
}

/** Alone, one or two letters are often a misread icon. Other scripts say a lot with two. */
const isName = (text: string) => {
	const plain = normalizeText(text);
	return plain.length > 2 || /[\u0250-\uffff]{2}/.test(plain);
};

const awayFrom = ({ x, y }: ScreenPoint, box: TextBox) =>
	Math.hypot(box.x + box.width / 2 - x, box.y + box.height / 2 - y);

/** Guesses the new name of a target from the labels that were there, and those that are there now. */
export function guessName(
	{ label, at, size }: Target,
	before: readonly ScreenLine[],
	now: readonly ScreenLine[],
	area: Size,
): string | undefined {
	if (!label) return undefined;
	const fresh = now.filter(
		({ text }) => isName(text) && !findLabel(before, { text, almost: true }),
	);
	const [place] = at ? placesOf(at, size ?? area, area) : [];
	const here = place && labelAt(fresh, place);
	if (here) return here.text;
	const alike = fresh
		.map((line) => ({
			text: line.text,
			shared: sharedWords(label, line.text),
			away: place ? awayFrom(place, line) : 0,
		}))
		.filter(({ shared }) => shared >= LEAST_SHARED)
		.sort((a, b) => b.shared - a.shared || a.away - b.away);
	if (alike.length) return alike[0].text;
	// Counters and clocks are new each time.
	const [only, ...others] = fresh.filter(({ text }) => !/\d/.test(text));
	return only && !others.length && wordsOf(only.text).size <= 4 ? only.text : undefined;
}

/**
 * What the steps of the last take were on, and what was beside that. When its
 * pictures are read again, one of these may be missed.
 */
function knownLabels({ steps }: OldTake): ScreenLine[] {
	return [...steps.values()].flatMap(({ target }) => {
		const { label, box, near } = target ?? {};
		const names = [...(label && box ? [{ ...box, text: label }] : []), ...(near ? [near] : [])];
		return names.map((name) => ({
			...name,
			confidence: 100,
			words: name.text.split(/\s+/).map((text) => ({ ...name, text })),
		}));
	});
}

/** What a button that isn't found could be called now. */
export async function newNameOf(
	target: Target | undefined,
	old: OldTake,
	id: string,
	now: ScreenNow,
): Promise<string | undefined> {
	if (!target?.label) return undefined;
	const [before, lines] = await Promise.all([
		old.labels(id).catch((error) => {
			console.warn("Could not read the last take:", error);
			return [];
		}),
		now.read(),
	]);
	return guessName(target, [...before, ...knownLabels(old)], lines, now.edges);
}
