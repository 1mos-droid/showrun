import type { AgentStepBox } from "@/shared/agentSteps";

// Finds the button around a label, or the panel that a field is in, by looking
// at the picture. A recording knows where the words are, not what is around them.

export type Pixels = { data: Uint8ClampedArray; width: number; height: number };
export type Piece = {
	/** In shares of the recording. */
	box: AgentStepBox;
	/** How round its corners are, as a share of the recording's width. */
	radius: number;
};

/**
 * How different two colours are where a surface ends. Pale lines on white differ
 * little, and a video blurs strong ones, so each is tried.
 */
const DIFFERENCES = [26, 14, 8];
/** How much of a piece's edge has to be there. Less is a gap that the look went through. */
const MOST_OF_EDGE = 0.7;
/** A button can't be larger than this share of the recording. */
const LARGEST_BUTTON = { width: 0.45, height: 0.22 };
const LARGEST_PANEL = { width: 0.72, height: 0.8 };

type Edges = { left: number; top: number; right: number; bottom: number };
/** Where a surface ends, and how different the colours are there. */
type Surface = { edges: Edges; same: number };
type Spot = readonly [number, number];

const wide = ({ left, right }: Edges) => right - left;
const high = ({ top, bottom }: Edges) => bottom - top;

function look({ data, width, height }: Pixels, same: number) {
	const colorAt = ([x, y]: Spot) => {
		const column = Math.min(width - 1, Math.max(0, Math.round(x)));
		const row = Math.min(height - 1, Math.max(0, Math.round(y)));
		const index = (row * width + column) * 4;
		return [data[index], data[index + 1], data[index + 2]] as const;
	};
	type Seen = ReturnType<typeof colorAt>;
	const isSame = (one: Seen, other: Seen) =>
		one.every((value, index) => Math.abs(value - other[index]) <= same);
	/**
	 * Goes from a place until the surface ends. Gives how far that is. A surface
	 * can change its colour on the way, as long as it does so slowly.
	 */
	const reach = (from: Spot, [right, down]: Spot, start: Seen) => {
		const most = Math.max(width, height);
		let surface: Seen = start;
		for (let far = 0; far < most; far++) {
			const [x, y] = [from[0] + right * far, from[1] + down * far];
			if (x < 0 || y < 0 || x >= width || y >= height) return far;
			const seen = colorAt([x, y]);
			if (!isSame(seen, surface)) return far;
			const [red, green, blue] = surface.map(
				(value, index) => value * 0.85 + seen[index] * 0.15,
			);
			surface = [red, green, blue];
		}
		return most;
	};
	return { colorAt, isSame, reach };
}

/** How much of the edge is there: where the colour changes from inside to outside. */
function edgeShare(pixels: Pixels, { left, top, right, bottom }: Edges, same: number): number {
	const { colorAt, isSame } = look(pixels, same);
	const sides = [
		{ from: [left, top], to: [right, top], out: [0, -1] },
		{ from: [left, bottom], to: [right, bottom], out: [0, 1] },
		{ from: [left, top], to: [left, bottom], out: [-1, 0] },
		{ from: [right, top], to: [right, bottom], out: [1, 0] },
	].map(({ from, to, out }) => {
		const tries = 24;
		let found = 0;
		for (let index = 0; index < tries; index++) {
			// Not at the corners, which can be round.
			const along = 0.15 + (0.7 * index) / (tries - 1);
			const x = from[0] + (to[0] - from[0]) * along;
			const y = from[1] + (to[1] - from[1]) * along;
			const inside = colorAt([x - out[0] * 4, y - out[1] * 4]);
			// A line can be thin, with the same colour again behind it.
			const isEdge = [0, 1, 2, 3, 5].some(
				(far) => !isSame(inside, colorAt([x + out[0] * far, y + out[1] * far])),
			);
			if (isEdge) found++;
		}
		return found / tries;
	});
	// One side that is open is enough to have gone too far.
	return Math.min(...sides);
}

/** The surface that these edges lie on, out to where it ends on every side. */
function surfaceAround(
	pixels: Pixels,
	inner: Edges,
	gap: number,
	most: { width: number; height: number },
): Surface | null {
	for (const same of DIFFERENCES) {
		const edges = surfaceWith(pixels, inner, gap, same);
		if (
			wide(edges) > wide(inner) &&
			high(edges) > high(inner) &&
			wide(edges) <= most.width * pixels.width &&
			high(edges) <= most.height * pixels.height &&
			edgeShare(pixels, edges, same) >= MOST_OF_EDGE
		)
			return { edges, same };
	}
	return null;
}

function surfaceWith(pixels: Pixels, inner: Edges, gap: number, same: number): Edges {
	const { colorAt, reach } = look(pixels, same);
	const middle = { x: (inner.left + inner.right) / 2, y: (inner.top + inner.bottom) / 2 };
	const surface = colorAt([inner.left - gap, middle.y]);
	// An icon beside the words ends one row, but not the one above it.
	const rows = [0, 1, 2.5, 4].flatMap((far) => [inner.top - gap * far, inner.bottom + gap * far]);
	const sideways = (x: number, way: 1 | -1) =>
		Math.max(...[middle.y, ...rows].map((y) => reach([x, y], [way, 0], surface)));
	const left = inner.left - gap - sideways(inner.left - gap, -1);
	const right = inner.right + gap + sideways(inner.right + gap, 1);
	// Beside the words, where less is in the way.
	const columns = [0.25, 0.5, 0.75].flatMap((share) => [
		left + (inner.left - left) * share,
		right + (inner.right - right) * share,
	]);
	const top = inner.top - gap;
	const bottom = inner.bottom + gap;
	const up = Math.max(...columns.map((x) => reach([x, top], [0, -1], surface)));
	const down = Math.max(...columns.map((x) => reach([x, bottom], [0, 1], surface)));
	return { left, right, top: top - up, bottom: bottom + down };
}

/** How round the corners are: how far in on the diagonal the last of the edge is. */
function cornerOf(pixels: Pixels, { edges, same }: Surface, most: number): number {
	const { left, top, right, bottom } = edges;
	const { colorAt, isSame } = look(pixels, same);
	const surface = colorAt([left + 3, (top + bottom) / 2]);
	// A round corner takes this share of its radius from the diagonal.
	const share = 1 - Math.SQRT1_2;
	const found = [
		[left, top, 1, 1],
		[right, top, -1, 1],
	].map(([x, y, toRight, toBottom]) => {
		let last = 0;
		for (let far = 0; far < most * share; far++)
			if (!isSame(colorAt([x + toRight * far, y + toBottom * far]), surface)) last = far + 1;
		return last / share;
	});
	return Math.min(most, ...found);
}

/** The box with some room around it, when nothing is found. */
function roomy({ width, height }: Pixels, { left, top, right, bottom }: Edges): Edges {
	const room = Math.max(8, (bottom - top) * 0.9);
	return {
		left: Math.max(0, left - room * 1.4),
		top: Math.max(0, top - room),
		right: Math.min(width, right + room * 1.4),
		bottom: Math.min(height, bottom + room),
	};
}

export function findPiece(
	pixels: Pixels,
	label: AgentStepBox,
	lifts: "button" | "panel" | "card",
): Piece {
	const { width, height } = pixels;
	const words: Edges = {
		left: label.x * width,
		top: label.y * height,
		right: (label.x + label.width) * width,
		bottom: (label.y + label.height) * height,
	};
	const gap = Math.max(2, Math.min(high(words), height * 0.03) * 0.12);
	const button = surfaceAround(
		pixels,
		words,
		gap,
		lifts === "card" ? LARGEST_PANEL : LARGEST_BUTTON,
	);
	// Past the line around a field.
	const panel =
		lifts === "panel" && button
			? surfaceAround(pixels, button.edges, Math.max(4, width * 0.006), LARGEST_PANEL)
			: null;
	const found = panel ?? button;
	const edges = found?.edges ?? roomy(pixels, words);
	const most = Math.min(high(edges) / 2, width * 0.04);
	const round = found ? cornerOf(pixels, found, most) : high(edges) * 0.12;
	return {
		box: {
			x: edges.left / width,
			y: edges.top / height,
			width: wide(edges) / width,
			height: high(edges) / height,
		},
		radius: round / width,
	};
}
