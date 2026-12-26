/** A part of a recording's picture, from 0 to 1, from the left and from the top. */
export type BlurredArea = { x: number; y: number; width: number; height: number };

/** The parts of a live take that nobody could read, in a file or a message. */
export function readBlurredAreas(value: unknown): BlurredArea[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const isPart = (part: unknown): part is number =>
		typeof part === "number" && part >= 0 && part <= 1;
	const areas = value.flatMap((area) => {
		const { x, y, width, height } = (area ?? {}) as Partial<BlurredArea>;
		return isPart(x) && isPart(y) && isPart(width) && isPart(height)
			? [{ x, y, width, height }]
			: [];
	});
	return areas.length > 0 ? areas : undefined;
}
