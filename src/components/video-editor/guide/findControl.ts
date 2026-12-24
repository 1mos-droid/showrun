// A step knows where the words on a button are. In a guide's picture, the mark
// looks better around the whole button, so this looks for the button's edges.

export type Rect = { x: number; y: number; width: number; height: number };
export type Pixels = { data: Uint8ClampedArray; width: number; height: number };

/** How much the color changes at an edge, as the sum of red, green and blue. */
const EDGE = 30;
/** An edge is soft when the picture was scaled, so colors are compared this many pixels apart. */
const SOFT = 4;
/** How far the edges can be from the words, measured in the words' height. */
const FAR_ABOVE = 2;
const FAR_BESIDE = 12;
/** So many lines go up and down from the words. The pointer or an icon may be in the way of some. */
const LINES = 9;
const STRAIGHT_SHARE = 2 / 3;

type Point = { x: number; y: number };

/** How many pixels it is to the next edge. Null when there is none so close. */
function toEdge(
	{ data, width, height }: Pixels,
	from: Point,
	direction: Point,
	limit: number,
): number | null {
	const at = (distance: number) => {
		const x = Math.round(from.x + direction.x * distance);
		const y = Math.round(from.y + direction.y * distance);
		return x < 0 || y < 0 || x >= width || y >= height ? null : 4 * (y * width + x);
	};
	for (let distance = 1; distance <= limit; distance++) {
		const now = at(distance);
		const before = at(Math.max(0, distance - SOFT));
		if (now === null || before === null) return null;
		const change =
			Math.abs(data[now] - data[before]) +
			Math.abs(data[now + 1] - data[before + 1]) +
			Math.abs(data[now + 2] - data[before + 2]);
		if (change > EDGE) return distance;
	}
	return null;
}

/** The distance on which most lines agree. Letters nearby are all at different ones. */
function straight(distances: readonly (number | null)[]): number | null {
	const found = distances.filter((distance) => distance !== null).sort((a, b) => a - b);
	const middle = found[Math.floor(found.length / 2)];
	const agree = found.filter((distance) => Math.abs(distance - middle) <= SOFT / 2);
	return agree.length >= distances.length * STRAIGHT_SHARE ? middle : null;
}

/** The button or the field around some words. Null for words that stand alone. */
export function findControl(pixels: Pixels, words: Rect): Rect | null {
	const { x, y, width, height } = words;
	if (width < 1 || height < 1) return null;
	// The letters' own edges are soft, too, and stand out a little.
	const gap = Math.max(2, Math.round(height * 0.2));
	const across = Array.from({ length: LINES }, (_, line) => x + ((line + 0.5) * width) / LINES);
	const upOrDown = (fromY: number, direction: 1 | -1) => {
		const from = fromY + direction * gap;
		const limit = FAR_ABOVE * height - gap;
		const distance = straight(
			across.map((lineX) =>
				toEdge(pixels, { x: lineX, y: from }, { x: 0, y: direction }, limit),
			),
		);
		return distance === null ? null : distance + gap;
	};
	const above = upOrDown(y, -1);
	const below = upOrDown(y + height, 1);
	if (above === null || below === null) return null;

	// Beside the words may be an icon, so most lines go above and below of it.
	const rows = [
		y - above * 0.65,
		y - above * 0.35,
		y + height / 2,
		y + height + below * 0.35,
		y + height + below * 0.65,
	];
	const leftOrRight = (fromX: number, direction: 1 | -1) => {
		const found = rows
			.map((lineY) =>
				toEdge(pixels, { x: fromX, y: lineY }, { x: direction, y: 0 }, FAR_BESIDE * height),
			)
			.filter((distance) => distance !== null)
			.sort((a, b) => b - a);
		// The lines near a round corner are shorter, and one may miss the edge.
		return found.length > rows.length / 2 ? found[1] : null;
	};
	const left = leftOrRight(x - 1, -1);
	const right = leftOrRight(x + width + 1, 1);
	if (left === null || right === null) return null;
	return {
		x: x - left,
		y: y - above,
		width: width + left + right,
		height: height + above + below,
	};
}

/** How much of the picture around the words has to be read for this. */
export function areaAround(words: Rect, picture: { width: number; height: number }): Rect {
	const x = Math.max(0, Math.floor(words.x - FAR_BESIDE * words.height) - SOFT);
	const y = Math.max(0, Math.floor(words.y - FAR_ABOVE * words.height) - SOFT);
	const right = words.x + words.width + FAR_BESIDE * words.height + SOFT;
	const bottom = words.y + words.height + FAR_ABOVE * words.height + SOFT;
	return {
		x,
		y,
		width: Math.min(picture.width, Math.ceil(right)) - x,
		height: Math.min(picture.height, Math.ceil(bottom)) - y,
	};
}
