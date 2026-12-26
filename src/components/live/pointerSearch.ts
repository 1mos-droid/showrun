type Place = { x: number; y: number };
type Area = Place & { width: number; height: number };

/** Around the tip of the pointer, in pixels of what is shared. */
const SIZE = 48;
const AWAY_PX = 100;
/** How long a picture may take to show where the pointer went. */
const SETTLE_MS = 500;
const REMEMBERED = 5;
/** A pointer changes some of the pixels around its tip. More than half is something else. */
const MOST = (SIZE * SIZE) / 2;

/**
 * Finds out whether the system's pointer is in the picture of a shared window.
 * Windows leaves it out on some computers, and nobody says so. But a place where
 * it has rested looks different once it is gone, if it was in the picture.
 */
export class PointerSearch {
	private last: Place | null = null;
	private movedAtMs = 0;
	private rest: { place: Place; before: Uint8ClampedArray } | null = null;
	/** Whether the last places looked different afterwards. */
	private seen: boolean[] = [];
	/** There is no pointer in the picture. */
	isMissing = false;

	/** @param read Gives the colors in a part of what is shared, or null when nothing is. */
	constructor(private readonly read: (area: Area) => Uint8ClampedArray | null) {}

	/** Told a few times a second where the pointer is, in pixels. Null when it is outside. */
	look(place: Place | null, nowMs: number, lateMs = 0) {
		if (place?.x !== this.last?.x || place?.y !== this.last?.y) this.movedAtMs = nowMs;
		this.last = place;
		if (!place || nowMs - this.movedAtMs < SETTLE_MS + lateMs) return;
		const { rest } = this;
		if (rest && Math.hypot(place.x - rest.place.x, place.y - rest.place.y) < AWAY_PX) return;
		const [before, after] = [this.around(place), rest && this.around(rest.place)];
		this.rest = before && { place, before };
		const changed = rest && after ? difference(rest.before, after) : MOST;
		if (changed >= MOST) return;
		this.seen = [...this.seen, changed > 0].slice(-REMEMBERED);
		const { length } = this.seen;
		const misses = this.seen.filter((isSeen) => !isSeen).length;
		// A button that lights up can look like a pointer, so one place doesn't change much.
		this.isMissing = misses >= (this.isMissing ? length / 2 : Math.max(2, length * 0.75));
	}

	/** Something else is shared. */
	clear() {
		this.last = this.rest = null;
	}

	private around({ x, y }: Place) {
		const [left, top] = [Math.round(x) - SIZE / 2, Math.round(y) - SIZE / 2];
		return this.read({ x: left, y: top, width: SIZE, height: SIZE });
	}
}

/** How many colors are clearly different. */
const difference = (before: Uint8ClampedArray, after: Uint8ClampedArray) =>
	before.filter((value, at) => at % 4 === 1 && Math.abs(value - after[at]) > 30).length;
