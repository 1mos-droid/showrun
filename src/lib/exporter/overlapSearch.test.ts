import { describe, expect, it } from "vitest";
import { OverlapSearch } from "./overlapSearch";

function noise(length: number, seed: number) {
	let state = seed;
	return Float32Array.from({ length }, () => {
		state = (state * 16807) % 2147483647;
		return state / 1073741824 - 1;
	});
}

/** The definition: multiply and add every fourth sample of all channels at every position. */
function bestByDefinition(
	written: Float32Array[],
	writtenAt: number,
	source: Float32Array[],
	first: number,
	last: number,
	overlap: number,
) {
	let best = first;
	let bestScore = -Infinity;
	for (let position = first; position <= last; position += 4) {
		let score = 0;
		for (let i = 0; i < overlap; i += 4) {
			written.forEach((channel, c) => {
				score += channel[writtenAt + i] * source[c][position + i];
			});
		}
		if (score > bestScore) {
			bestScore = score;
			best = position;
		}
	}
	return best;
}

describe("OverlapSearch", () => {
	it.each([1, 2, 3])("finds the best position for %i channels", (channelCount) => {
		// An overlap and range that are not a multiple of the step or of the unrolled loop.
		const overlap = 331;
		const range = 402;
		const written = Array.from({ length: channelCount }, (_, c) => noise(4000, c + 1));
		const source = Array.from({ length: channelCount }, (_, c) => noise(4000, c + 50));
		const search = new OverlapSearch(channelCount, overlap, range);
		for (let at = 0; at < 3000; at += 97) {
			// The range is shorter where the audio begins or ends.
			const last = at + range - (at % 5) * 40;
			expect(search.find(written, at, source, at, last)).toBe(
				bestByDefinition(written, at, source, at, last, overlap),
			);
		}
	});

	it("continues a sound where it left off", () => {
		const tone = Float32Array.from({ length: 4000 }, (_, i) => Math.sin(i / 20) + i / 1e4);
		const search = new OverlapSearch(1, 400, 200);
		expect(search.find([tone.slice(1020)], 0, [tone], 1000, 1100)).toBe(1020);
	});

	it("has no answer for audio that is not a number", () => {
		const broken = [new Float32Array(1000).fill(Number.NaN)];
		expect(new OverlapSearch(1, 100, 100).find(broken, 0, broken, 0, 100)).toBeNull();
	});
});
