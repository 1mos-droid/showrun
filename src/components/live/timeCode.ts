// A time that a picture can show and a program can read back, to measure how
// long a picture takes: a grid of large white and black fields.

export const CODE_COLUMNS = 6;
export const CODE_ROWS = 4;

const TIME_BITS = 20;
/** The time starts again after this, about 17 minutes. */
const TIME_RANGE = 2 ** TIME_BITS;

const ones = (value: number) => [...value.toString(2)].filter((digit) => digit === "1").length;

/** Whether each field is white, row by row. */
export function writeTimeCode(timeMs: number): boolean[] {
	const time = Math.floor(timeMs) % TIME_RANGE;
	const check = ones(time) % 4;
	return [
		...Array.from({ length: TIME_BITS }, (_, bit) => ((time >> bit) & 1) === 1),
		// One of each, to know what white and black look like.
		true,
		false,
		(check & 1) === 1,
		(check & 2) === 2,
	];
}

/** How old the code is, from how bright its fields are, or null if it can't be read. */
export function readTimeCode(brightness: readonly number[], nowMs: number): number | null {
	const [white, black] = brightness.slice(TIME_BITS);
	if (white - black < 40) return null;
	const isWhite = brightness.map((value) => value > (white + black) / 2);
	let time = 0;
	for (let bit = 0; bit < TIME_BITS; bit++) if (isWhite[bit]) time |= 1 << bit;
	const check = (isWhite[TIME_BITS + 2] ? 1 : 0) + (isWhite[TIME_BITS + 3] ? 2 : 0);
	if (ones(time) % 4 !== check) return null;
	const age = ((Math.floor(nowMs) % TIME_RANGE) - time + TIME_RANGE) % TIME_RANGE;
	// A picture can't come from the future, so this one was read wrong.
	return age > TIME_RANGE / 2 ? null : age;
}
