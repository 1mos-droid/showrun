// Places things in the room in front of the film's camera. Right, down and
// toward the camera are positive, and at depth 0 a point is a point.

/** Four columns, as WebGL takes them. */
export type Matrix = readonly number[];

/** How far the camera is from depth 0. */
export const CAMERA = 1900;

export type Turn = { x?: number; y?: number; z?: number };

const RADIANS = Math.PI / 180;

export function multiply(one: Matrix, other: Matrix): Matrix {
	return Array.from({ length: 16 }, (_, index) => {
		const [column, row] = [Math.floor(index / 4), index % 4];
		let sum = 0;
		for (let step = 0; step < 4; step++) sum += one[step * 4 + row] * other[column * 4 + step];
		return sum;
	});
}

/** Something at a place, turned around its own middle by degrees, and at a size. */
export function place(at: { x: number; y: number; z?: number }, turn: Turn = {}, size = 1): Matrix {
	const [a, b, c] = [turn.x ?? 0, turn.y ?? 0, turn.z ?? 0].map((degrees) => degrees * RADIANS);
	const [sa, ca, sb, cb, sc, cc] = [a, b, c].flatMap((angle) => [
		Math.sin(angle),
		Math.cos(angle),
	]);
	// First around x, then around y, then around z.
	return [
		size * cb * cc,
		size * cb * sc,
		size * -sb,
		0,
		size * (sa * sb * cc - ca * sc),
		size * (sa * sb * sc + ca * cc),
		size * sa * cb,
		0,
		size * (ca * sb * cc + sa * sc),
		size * (ca * sb * sc - sa * cc),
		size * ca * cb,
		0,
		at.x,
		at.y,
		at.z ?? 0,
		1,
	];
}

/** Moves something within its own plane. */
export const shifted = (matrix: Matrix, x: number, y: number, z = 0): Matrix =>
	multiply(matrix, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);

/** Where the camera sees a point, from the middle of the picture. */
export function seen(matrix: Matrix, x: number, y: number, z = 0): { x: number; y: number } {
	const at = [0, 1, 2].map(
		(row) => matrix[row] * x + matrix[4 + row] * y + matrix[8 + row] * z + matrix[12 + row],
	);
	const size = CAMERA / Math.max(1, CAMERA - at[2]);
	return { x: at[0] * size, y: at[1] * size };
}
