import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	findPhrases,
	findPointerMoves,
	findStillPicture,
	isVoice,
	leaveOut,
	readLevels,
	type Span,
} from "./stillParts";

const ffmpeg = createRequire(import.meta.url)("ffmpeg-static") as string | null;
const hasFfmpeg = Boolean(ffmpeg && fs.existsSync(ffmpeg));

/** The same spans, give or take one picture or a soft end of a word. */
function expectSpans(actual: readonly Span[], expected: [number, number][], off = 110) {
	expect(actual.map(({ startMs, endMs }) => [startMs, endMs])).toHaveLength(expected.length);
	for (const [index, { startMs, endMs }] of actual.entries()) {
		expect(Math.abs(startMs - expected[index][0])).toBeLessThanOrEqual(off);
		expect(Math.abs(endMs - expected[index][1])).toBeLessThanOrEqual(off);
	}
}

describe.skipIf(!hasFfmpeg)("a finished take", () => {
	const reading = { ffmpeg: ffmpeg as string };
	let dir: string;
	beforeAll(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "still-"));
	});
	afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

	const make = (name: string, args: string[]) => {
		const file = path.join(dir, name);
		execFileSync(reading.ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...args, file]);
		return file;
	};

	it("tells when its picture stands still", async () => {
		const box = (x: number, y: number, w: number, h: number, when: string) =>
			`drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=black:t=fill:enable='${when}'`;
		const video = make("take.mp4", [
			...["-f", "lavfi", "-i", "color=white:size=1280x720:rate=30:duration=9"],
			...["-f", "lavfi", "-i", "color=gray:size=400x720:rate=30:duration=9"],
			...["-f", "lavfi", "-i", "color=black:size=12x12:rate=30:duration=9"],
			"-filter_complex",
			[
				// A caret blinks all the time. A menu opens at 2 s and stays.
				`[0]${box(40, 40, 2, 20, "lt(mod(t,1),0.5)")},${box(800, 100, 240, 300, "gte(t,2)")}[a]`,
				// A panel slides in from 4 to 5 s, and a small spinner turns from 5 to 7 s.
				"[a][1]overlay=x='W-400*clip(t-4,0,1)':eval=frame[b]",
				"[b][2]overlay=x='300+12*mod(floor(t*8),2)':y=340:eval=frame:enable='between(t,5,7)'",
			].join(";"),
			...["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"],
		]);
		const seen: number[] = [];
		const still = await findStillPicture(reading, video, 9000, (done) => seen.push(done));
		expectSpans(still, [
			[0, 2000],
			[2000, 4000],
			[5000, 9000],
		]);
		expect(seen.length).toBeGreaterThan(2);
		expect(Math.max(...seen)).toBeLessThanOrEqual(1);
	});

	it("counts time without any new pictures as still, at the start and the end too", async () => {
		// One picture at 0.5 s and one at 4 s, as in a recording of a still screen.
		const video = make("few.mp4", [
			...["-f", "lavfi", "-i", "color=white:size=640x360:rate=10:duration=5"],
			...[
				"-vf",
				"drawbox=w=300:h=300:color=black:t=fill:enable='gte(t,4)',select='eq(n,5)+eq(n,40)'",
			],
			...["-fps_mode", "vfr", "-copyts", "-c:v", "libx264", "-pix_fmt", "yuv420p"],
		]);
		expectSpans(await findStillPicture(reading, video, 8000), [
			[0, 4000],
			[4000, 8000],
		]);
	});

	it("finds spoken phrases, whatever the microphone", async () => {
		// Two tones stand for two sentences, over the noise of a room.
		const speak = (volume: number, noise: number) => [
			...["-f", "lavfi", "-i"],
			`aevalsrc='${volume}*sin(2*PI*220*t)*(between(t,1,2)+between(t,2.2,3)+between(t,4.5,6))+${noise}*(random(0)-0.5)':d=8:s=16000`,
		];
		for (const [volume, noise] of [
			[0.5, 0.002],
			[0.02, 0.0005],
			[0.3, 0.04],
		]) {
			const levels = await readLevels(
				reading,
				make(`voice-${volume}.wav`, speak(volume, noise)),
			);
			const phrases = findPhrases(levels);
			// The short pause at 2.1 s belongs to the sentence.
			expectSpans(phrases, [
				[1000, 3000],
				[4500, 6000],
			]);
			expect(isVoice(phrases)).toBe(true);
		}
	});

	it("doesn't take music for a voice", async () => {
		// Loud and soft beats, without a pause.
		const file = make("music.wav", [
			...["-f", "lavfi", "-i"],
			"aevalsrc='(0.35+0.25*sin(2*PI*2*t))*sin(2*PI*220*t)':d=8:s=16000",
		]);
		const phrases = findPhrases(await readLevels(reading, file));
		expect(phrases).toHaveLength(1);
		expect(isVoice(phrases)).toBe(false);
		const silence = make("silence.wav", [
			...["-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "2"],
		]);
		expect(findPhrases(await readLevels(reading, silence))).toEqual([]);
	});

	it("says when it can't be read", async () => {
		const broken = path.join(dir, "broken.mp4");
		fs.writeFileSync(broken, "no video");
		await expect(findStillPicture(reading, broken, 1000)).rejects.toThrow(
			/Invalid|moov|broken/,
		);
		const stop = AbortSignal.abort();
		await expect(readLevels({ ...reading, signal: stop }, broken)).rejects.toThrow("abort");
	});
});

describe("the pointer", () => {
	it("moves from when it sets off until it rests", () => {
		const samples = [
			{ timeMs: 0, cx: 0.5, cy: 0.5 },
			{ timeMs: 1000, cx: 0.5, cy: 0.5 },
			{ timeMs: 1030, cx: 0.52, cy: 0.5 },
			{ timeMs: 1060, cx: 0.55, cy: 0.5 },
			// It trembles, which nobody sees.
			{ timeMs: 2000, cx: 0.5505, cy: 0.5 },
			{ timeMs: 3000, cx: 0.5505, cy: 0.5 },
			{ timeMs: 3030, cx: 0.4, cy: 0.5 },
			{ timeMs: 3130, cx: 0.4, cy: 0.5 },
			{ timeMs: 3160, cx: 0.3, cy: 0.5 },
		];
		expect(findPointerMoves(samples)).toEqual([
			{ startMs: 1000, endMs: 1060 },
			{ startMs: 3000, endMs: 3160 },
		]);
		expect(findPointerMoves([])).toEqual([]);
	});
});

describe("leaveOut", () => {
	it("keeps what is left, if it is long enough", () => {
		const others = [
			{ startMs: 3000, endMs: 4000 },
			{ startMs: 500, endMs: 1000 },
			{ startMs: 3500, endMs: 3600 },
			{ startMs: 4200, endMs: 4300 },
		];
		expect(leaveOut([{ startMs: 0, endMs: 5000 }], others)).toEqual([
			{ startMs: 0, endMs: 500 },
			{ startMs: 1000, endMs: 3000 },
			{ startMs: 4300, endMs: 5000 },
		]);
	});
});
