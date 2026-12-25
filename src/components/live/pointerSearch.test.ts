import { describe, expect, it } from "vitest";
import { PointerSearch } from "./pointerSearch";

/** A window with some text in it, and a pointer that may be in its picture. */
function tryOut({ isInPicture = true, lateMs = 0 } = {}) {
	let nowMs = 0;
	let pointer: { x: number; y: number } | null = null;
	/** Where the pointer was at which moment, for a picture that is late. */
	const trail: { atMs: number; place: typeof pointer }[] = [];
	const lit: { x: number; y: number; width: number; height: number }[] = [];
	const screen = { isInPicture };
	const colorAt = (x: number, y: number, place: typeof pointer) => {
		if (screen.isInPicture && place) {
			const [right, down] = [x - place.x, y - place.y];
			if (right >= 0 && down >= 0 && down < 19 && right < Math.min(12, down)) return 0;
		}
		const isLit = lit.some(
			(it) =>
				place &&
				[x, place.x].every((at) => at >= it.x && at < it.x + it.width) &&
				[y, place.y].every((at) => at >= it.y && at < it.y + it.height),
		);
		if (isLit) return 170;
		return (x * 7 + y * 13) % 31 === 0 ? 40 : 250;
	};
	const search = new PointerSearch(({ x, y, width, height }) => {
		const shown = trail.filter(({ atMs }) => atMs <= nowMs - lateMs).at(-1)?.place ?? null;
		const colors = new Uint8ClampedArray(width * height * 4);
		for (let at = 0; at < width * height; at++)
			colors.fill(
				colorAt(x + (at % width), y + Math.floor(at / width), shown),
				at * 4,
				at * 4 + 4,
			);
		return colors;
	});
	const rest = (place: typeof pointer, forMs: number) => {
		pointer = place;
		trail.push({ atMs: nowMs, place });
		for (const end = nowMs + forMs; nowMs < end; nowMs += 200)
			search.look(pointer, nowMs, lateMs);
	};
	return { search, rest, lit, screen };
}

const places = [
	{ x: 100, y: 100 },
	{ x: 500, y: 120 },
	{ x: 300, y: 400 },
	{ x: 640, y: 300 },
	{ x: 80, y: 360 },
];

describe("PointerSearch", () => {
	it("never misses a pointer that is in the picture", () => {
		const { search, rest } = tryOut();
		for (const place of [...places, ...places]) {
			rest(place, 1000);
			expect(search.isMissing).toBe(false);
		}
	});

	it("notices after three places that there is none", () => {
		const { search, rest } = tryOut({ isInPicture: false });
		rest(places[0], 1000);
		rest(places[1], 1000);
		expect(search.isMissing).toBe(false);
		rest(places[2], 1000);
		expect(search.isMissing).toBe(true);
	});

	it.each([
		true,
		false,
	])("isn't fooled by a picture that is late (pointer: %s)", (isInPicture) => {
		const { search, rest } = tryOut({ isInPicture, lateMs: 700 });
		for (const place of places) rest(place, 2000);
		expect(search.isMissing).toBe(!isInPicture);
	});

	it("draws no conclusion from a row that lights up under the pointer", () => {
		const { search, rest, lit } = tryOut({ isInPicture: false });
		lit.push({ x: 0, y: 60, width: 800, height: 80 });
		rest(places[0], 1000);
		rest(places[2], 1000);
		rest(places[0], 1000);
		rest(places[2], 1000);
		expect(search.isMissing).toBe(false);
		rest(places[3], 1000);
		rest(places[4], 1000);
		expect(search.isMissing).toBe(true);
	});

	it("comes back once the pointer is in the picture after all", () => {
		// Another window was in front of the shared one, for example.
		const { search, rest, screen } = tryOut({ isInPicture: false });
		for (const place of places) rest(place, 1000);
		expect(search.isMissing).toBe(true);
		screen.isInPicture = true;
		for (const place of places) rest(place, 1000);
		expect(search.isMissing).toBe(false);
	});

	it("learns nothing from a pointer that never rests or is outside", () => {
		const { search, rest } = tryOut({ isInPicture: false });
		for (let turn = 0; turn < 10; turn++) for (const place of places) rest(place, 200);
		rest(null, 5000);
		expect(search.isMissing).toBe(false);
	});
});
