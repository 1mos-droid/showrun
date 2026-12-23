/** Positions and samples are compared in steps of four, which is precise enough at 48 kHz. */
const STEP = 4;

/** Every fourth sample, with all channels side by side, so comparing reads memory in order. */
function gather(channels: Float32Array[], start: number, count: number, target: Float64Array) {
	const { length } = channels;
	for (let c = 0; c < length; c++) {
		const channel = channels[c];
		for (let i = 0; i < count; i++) target[i * length + c] = channel[start + i * STEP];
	}
}

/** Keeps four running sums, because each addition otherwise waits for the previous one. */
function correlate(tail: Float64Array, input: Float64Array, at: number) {
	const unrolled = tail.length - (tail.length % 4);
	let a = 0;
	let b = 0;
	let c = 0;
	let d = 0;
	for (let i = 0; i < unrolled; i += 4) {
		a += tail[i] * input[at + i];
		b += tail[i + 1] * input[at + i + 1];
		c += tail[i + 2] * input[at + i + 2];
		d += tail[i + 3] * input[at + i + 3];
	}
	let sum = a + b + c + d;
	for (let i = unrolled; i < tail.length; i++) sum += tail[i] * input[at + i];
	return sum;
}

/**
 * Finds where to continue reading so that the next window lines up with the sound already
 * written. Time-stretching repeats or drops pieces of audio, and a bad seam is audible.
 */
export class OverlapSearch {
	// Doubles, so that comparing does not convert every sample again.
	private readonly tail: Float64Array;
	private readonly input: Float64Array;
	private readonly overlapCount: number;

	/** Compares `overlap` samples at each position, within a range of at most `range` samples. */
	constructor(
		private readonly channelCount: number,
		overlap: number,
		range: number,
	) {
		this.overlapCount = Math.ceil(overlap / STEP);
		this.tail = new Float64Array(this.overlapCount * channelCount);
		this.input = new Float64Array(
			(Math.floor(range / STEP) + this.overlapCount) * channelCount,
		);
	}

	/** Returns the position from `first` to `last` that correlates best, or null without any. */
	find(
		written: Float32Array[],
		writtenAt: number,
		source: Float32Array[],
		first: number,
		last: number,
	): number | null {
		const { tail, input, channelCount, overlapCount } = this;
		const positions = Math.floor((last - first) / STEP) + 1;
		gather(written, writtenAt, overlapCount, tail);
		gather(source, first, positions - 1 + overlapCount, input);

		let best = -1;
		let bestScore = -Infinity;
		for (let position = 0; position < positions; position++) {
			const score = correlate(tail, input, position * channelCount);
			if (score > bestScore) {
				bestScore = score;
				best = position;
			}
		}
		return best < 0 ? null : first + best * STEP;
	}
}
