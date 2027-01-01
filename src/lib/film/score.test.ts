import { describe, expect, it } from "vitest";
import type { Score } from "@/shared/film";
import { playScore, SAMPLE_RATE, writeWav } from "./score";

const beat = 60 / 124;
const score: Score = {
	seconds: beat * 8,
	tempo: 124,
	parts: [
		{ from: 0, to: 2, energy: "build" },
		{ from: 2, to: 6, energy: "full" },
		{ from: 6, to: 8, energy: "close" },
	],
	cues: [{ at: 1, kind: "click" }],
	music: "on",
};
/** How loud a stretch is. */
function loudness(side: Float32Array, from: number, to: number) {
	const part = side.subarray(Math.round(from * SAMPLE_RATE), Math.round(to * SAMPLE_RATE));
	return Math.sqrt(part.reduce((sum, value) => sum + value * value, 0) / part.length);
}

describe("the film's sound", () => {
	const sound = playScore(score);

	it("is as long as the film, never distorts and always sounds the same", () => {
		expect(sound.left.length).toBe(Math.ceil(score.seconds * SAMPLE_RATE));
		for (const side of [sound.left, sound.right]) {
			expect(side.every((value) => Math.abs(value) <= 0.9)).toBe(true);
			expect(Math.abs(side[side.length - 1])).toBeLessThan(0.001);
		}
		expect(playScore(score).left).toEqual(sound.left);
	});

	it("gets louder when the music lands", () => {
		const { left } = sound;
		expect(loudness(left, beat * 2, beat * 6)).toBeGreaterThan(
			1.3 * loudness(left, 0, beat * 1.5),
		);
	});

	it("puts a click where it belongs, without music too", () => {
		const { left } = playScore({ ...score, music: undefined });
		const first = left.findIndex((value) => Math.abs(value) > 0.01);
		expect(first / SAMPLE_RATE).toBeCloseTo(1, 2);
		expect(loudness(left, 1.5, 3)).toBe(0);
	});

	it("has calm music too, which is another piece and keeps the same rules", () => {
		const { left, right } = playScore({ ...score, music: "calm" });
		expect(left).not.toEqual(sound.left);
		for (const side of [left, right])
			expect(side.every((value) => Math.abs(value) <= 0.9)).toBe(true);
		expect(loudness(left, beat * 2, beat * 6)).toBeGreaterThan(loudness(left, 0, beat));
		expect(loudness(left, 0, beat * 8)).toBeLessThan(loudness(sound.left, 0, beat * 8));
	});

	it("writes a WAV file", () => {
		const wav = writeWav({ left: new Float32Array([0, 1]), right: new Float32Array([0, -1]) });
		const view = new DataView(wav.buffer);
		expect(String.fromCharCode(...wav.subarray(0, 4))).toBe("RIFF");
		expect(view.getUint32(40, true)).toBe(8);
		expect([view.getInt16(48, true), view.getInt16(50, true)]).toEqual([32767, -32767]);
	});
});
