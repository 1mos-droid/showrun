// How things in a film start and stop. Each takes the share of time that has
// passed and gives the share of the way.

export const clamp = (value: number, from = 0, to = 1) => Math.min(to, Math.max(from, value));
export const mix = (from: number, to: number, share: number) => from + (to - from) * share;

/** The share of a stretch of time that has passed. */
export const during = (now: number, start: number, length: number) => clamp((now - start) / length);

/** Arrives fast and settles slowly. */
export const settle = (share: number) => (share >= 1 ? 1 : 1 - 2 ** (-10 * share));
/** Leaves slowly and ends at full speed, into a cut. */
export const leave = (share: number) => share ** 3;
/** Gathers speed and slows down again. */
export const swing = (share: number) =>
	share < 0.5 ? 4 * share ** 3 : 1 - (-2 * share + 2) ** 3 / 2;

/** Goes a little too far and comes back. Takes seconds. */
export function spring(seconds: number, perSecond = 2.6, calm = 0.62): number {
	if (seconds <= 0) return 0;
	const speed = perSecond * 2 * Math.PI;
	const wave = speed * Math.sqrt(1 - calm * calm);
	const fading = Math.exp(-calm * speed * seconds);
	return (
		1 - fading * (Math.cos(wave * seconds) + ((calm * speed) / wave) * Math.sin(wave * seconds))
	);
}

/** Pressed down and let go, 1 at its deepest. Takes the seconds since the press. */
export function push(seconds: number): number {
	if (seconds <= -0.09) return 0;
	if (seconds < 0) return swing((seconds + 0.09) / 0.09);
	return Math.exp(-seconds * 11);
}
