type Place = { x: number; y: number };
type Area = Place & { width: number; height: number };

/** How long a picture may take to show where the pointer went. */
const SETTLE_MS = 500;
/** Around the tip of the pointer, in pixels of what is shared. */
const SIZE = 48;
const AWAY_PX = 100;
/** A pointer changes some of the pixels around its tip. More than half is something else. */
const [FEWEST, MOST] = [10, (SIZE * SIZE) / 2];
const CLEARLY = 30;
const REMEMBERED = 5;

/**
 * Finds out whether the system's pointer is in the picture of a shared window.
 *
 * Nobody says so: Windows leaves it out on some computers, and Chromium claims
 * that it is there on all of them. But a place where the pointer has rested
 * looks different once it is gone, if it was in the picture.
 */
export class PointerSearch {
	private last: Place | null = null;
	/** Since when the pointer is there. */
	private sinceMs = 0;
	private rest: { place: Place; before: Uint8ClampedArray } | null = null;
	private awaySinceMs: number | null = null;
	/** What the last places said: whether the pointer was seen there. */
	private seen: boolean[] = [];
	/** There is no pointer in the picture. */
	isMissing = false;

	/** @param read Gives the colors in a part of what is shared, or null when nothing is. */
	constructor(private readonly read: (area: Area) => Uint8ClampedArray | null) {}

	/** Told a few times a second where the pointer is, in pixels. Null when it is outside. */
	look(place: Place | null, nowMs: number, lateMs = 0) {
		const { last, rest } = this;
		const settleMs = SETTLE_MS + lateMs;
		if (place?.x !== last?.x || place?.y !== last?.y) this.sinceMs = nowMs;
		this.last = place;
		if (!rest) {
			if (!place || nowMs - this.sinceMs < settleMs) return;
			const before = this.read(around(place));
			this.rest = before && { place, before };
			return;
		}
		if (place && Math.hypot(place.x - rest.place.x, place.y - rest.place.y) < AWAY_PX) {
			this.awaySinceMs = null;
			return;
		}
		this.awaySinceMs ??= nowMs;
		if (nowMs - this.awaySinceMs < settleMs) return;
		this.rest = this.awaySinceMs = null;
		const after = this.read(around(rest.place));
		if (after?.length === rest.before.length) this.count(difference(rest.before, after));
	}

	/** Something else is shared. */
	clear() {
		this.last = this.rest = this.awaySinceMs = null;
	}

	private count(changed: number) {
		if (changed > MOST || (changed > 0 && changed < FEWEST)) return;
		this.seen = [...this.seen, changed > 0].slice(-REMEMBERED);
		const present = this.seen.filter(Boolean).length;
		const missing = this.seen.length - present;
		// A button that lights up can look like a pointer, so one place doesn't change much.
		this.isMissing = this.isMissing
			? present <= missing
			: missing >= 2 && missing >= present * 3;
	}
}

const around = ({ x, y }: Place): Area => ({
	x: Math.round(x) - SIZE / 2,
	y: Math.round(y) - SIZE / 2,
	width: SIZE,
	height: SIZE,
});

/** How many pixels are clearly another color. */
function difference(before: Uint8ClampedArray, after: Uint8ClampedArray) {
	let count = 0;
	for (let at = 0; at < before.length; at += 4)
		if ([0, 1, 2].some((color) => Math.abs(before[at + color] - after[at + color]) > CLEARLY))
			count++;
	return count;
}
