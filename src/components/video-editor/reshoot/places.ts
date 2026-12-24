import type { AgentStep, AgentStepBox } from "../../../shared/agentSteps";
import type { AnnotationRegion, CropRegion } from "../types";

// Where something is on the screen, and how it moves along with a button. All
// places here are fractions of the whole recording.

/** Where a step was done: around its label or what it typed, or else a single point. */
export function placeOf({ box, typedAt, at }: AgentStep): AgentStepBox | undefined {
	return box ?? typedAt ?? (at && { x: at.cx, y: at.cy, width: 0, height: 0 });
}

/** The places of a step in both takes, measured the same way. */
export function bothPlaces(before: AgentStep, after: AgentStep) {
	// A label can be readable in one take only. Then the clicked points compare better.
	const sameKind = !before.box === !after.box;
	const was = sameKind ? placeOf(before) : before.at && placeOf({ ...before, box: undefined });
	const is = sameKind ? placeOf(after) : after.at && placeOf({ ...after, box: undefined });
	return was && is ? { was, is } : undefined;
}

export const centerOf = ({ x, y, width, height }: AgentStepBox) => ({
	x: x + width / 2,
	y: y + height / 2,
});

/** The empty space between two boxes. */
export function gapBetween(a: AgentStepBox, b: AgentStepBox): number {
	const x = Math.max(a.x - (b.x + b.width), b.x - (a.x + a.width), 0);
	const y = Math.max(a.y - (b.y + b.height), b.y - (a.y + a.height), 0);
	return Math.hypot(x, y);
}

/** Beside something means past its edge, though they may touch a little. */
const OVERLAP = 0.25;

/** How far a thing moves in one direction when what it belongs to moves and changes its size. */
function shift(
	thing: { start: number; size: number },
	was: { start: number; size: number },
	is: { start: number; size: number },
) {
	const slack = Math.min(was.size, thing.size) * OVERLAP;
	const startEdge = is.start - was.start;
	const endEdge = is.start + is.size - (was.start + was.size);
	if (thing.start + thing.size <= was.start + slack) return startEdge;
	if (thing.start >= was.start + was.size - slack) return endEdge;
	return (startEdge + endEdge) / 2;
}

/** How far a note has to move to stay where it was next to a button. */
export function shiftWith(thing: AgentStepBox, was: AgentStepBox, is: AgentStepBox) {
	const [x, y] = (
		[
			["x", "width"],
			["y", "height"],
		] as const
	).map(([start, size]) =>
		shift(
			{ start: thing[start], size: thing[size] },
			{ start: was[start], size: was[size] },
			{ start: is[start], size: is[size] },
		),
	);
	return { x, y };
}

type Bounds = Pick<AnnotationRegion, "position" | "size">;

/** Notes are placed in percent of the cropped picture. */
export const toRecording = ({ position, size }: Bounds, crop: CropRegion): AgentStepBox => ({
	x: crop.x + (position.x / 100) * crop.width,
	y: crop.y + (position.y / 100) * crop.height,
	width: (size.width / 100) * crop.width,
	height: (size.height / 100) * crop.height,
});

export const toPicture = (box: AgentStepBox, crop: CropRegion): Bounds => ({
	position: {
		x: ((box.x - crop.x) / crop.width) * 100,
		y: ((box.y - crop.y) / crop.height) * 100,
	},
	size: { width: (box.width / crop.width) * 100, height: (box.height / crop.height) * 100 },
});

/** The smallest box around all of them. */
export function around(boxes: readonly AgentStepBox[]): AgentStepBox {
	const x = Math.min(...boxes.map((box) => box.x));
	const y = Math.min(...boxes.map((box) => box.y));
	return {
		x,
		y,
		width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
		height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
	};
}
