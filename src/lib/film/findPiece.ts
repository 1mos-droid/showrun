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

/** Colours closer than this are the same surface. Videos blur them a little. */
const SAME = 26;
/** A button can't be larger than this share of the recording. */
const LARGEST_BUTTON = { width: 0.45, height: 0.22 };
const LARGEST_PANEL = { width: 0.72, height: 0.8 };

type Edges = { left: number; top: number; right: number; bottom: number };
type Spot = readonly [number, number];

const wide = ({ left, right }: Edges) => right - left;
const high = ({ top, bottom }: Edges) => bottom - top;

function look({ data, width, height }: Pixels) {
	const colorAt = ([x, y]: Spot) => {
		const column = Math.min(width - 1, Math.max(0, Math.round(x)));
		const row = Math.min(height - 1, Math.max(0, Math.round(y)));
		const index = (row * width + column) * 4;
		return [data[index], data[index + 1], data[index + 2]] as const;
	};
	type Seen = ReturnType<typeof colorAt>;
	const apart = (one: Seen, other: Seen) =>
		Math.max(...one.map((value, index) => Math.abs(value - other[index])));
	/** Goes from a place until the surface ends. Gives how far that is. */
	const reach = (from: Spot, [right, down]: Spot, surface: Seen) => {
		const most = Math.max(width, height);
		for (let far = 0; far < most; far++) {
			const [x, y] = [from[0] + right * far, from[1] + down * far];
			if (x < 0 || y < 0 || x >= width || y >= height) return far;
			if (apart(colorAt([x, y]), surface) > SAME) return far;
		}
		return most;
	};
	return { colorAt, reach };
}

/** The surface that these edges lie on, out to where it ends on every side. */
function surfaceAround(pixels: Pixels, inner: Edges, gap: number): Edges | null {
	const { colorAt, reach } = look(pixels);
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
	const edges = { left, right, top: top - up, bottom: bottom + down };
	return wide(edges) > wide(inner) && high(edges) > high(inner) ? edges : null;
}

/** How far in from the corner the surface begins, on the diagonal. */
function cornerOf(pixels: Pixels, { left, top, right, bottom }: Edges, most: number): number {
	const { colorAt } = look(pixels);
	const surface = colorAt([left + 3, (top + bottom) / 2]);
	const found = [
		[left, top, 1, 1],
		[right, top, -1, 1],
	].map(([x, y, toRight, toBottom]) => {
		for (let far = 0; far < most; far++) {
			const seen = colorAt([x + toRight * far, y + toBottom * far]);
			if (Math.max(...seen.map((value, index) => Math.abs(value - surface[index]))) <= SAME)
				// A round corner takes this share of its radius from the diagonal.
				return far / (1 - Math.SQRT1_2);
		}
		return 0;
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

export function findPiece(pixels: Pixels, label: AgentStepBox, lifts: "button" | "panel"): Piece {
	const { width, height } = pixels;
	const words: Edges = {
		left: label.x * width,
		top: label.y * height,
		right: (label.x + label.width) * width,
		bottom: (label.y + label.height) * height,
	};
	const isWithin = (edges: Edges | null, most: { width: number; height: number }) =>
		edges && wide(edges) <= most.width * width && high(edges) <= most.height * height
			? edges
			: null;
	const gap = Math.max(2, high(words) * 0.12);
	const button = isWithin(surfaceAround(pixels, words, gap), LARGEST_BUTTON);
	// Past the line around a field.
	const panel =
		lifts === "panel" && button
			? isWithin(surfaceAround(pixels, button, Math.max(4, width * 0.006)), LARGEST_PANEL)
			: null;
	const edges = panel ?? button ?? roomy(pixels, words);
	const round = (panel ?? button) ? cornerOf(pixels, edges, high(edges) / 2) : high(edges) * 0.12;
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
