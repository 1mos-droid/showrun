import { spawn } from "node:child_process";
import os from "node:os";

// When nothing happens in a finished take: the picture stands still and nobody
// speaks. That is where waiting can be cut out without anyone noticing.

export type Span = { startMs: number; endMs: number };

type Reading = { ffmpeg: string; signal?: AbortSignal };

/** Pictures are compared this often, at this size. The shape doesn't matter. */
const RATE = 20;
const WIDTH = 320;
const HEIGHT = 180;
/** A point has to change this much to count: more than video compression changes it. */
const NOTICEABLE = 14;
/** A blinking caret or a small spinner changes fewer points than this. */
const SMALL_CHANGE = 24;
const SHORTEST_STILL_MS = 250;

/** Sound is measured in pieces this long. */
const LEVEL_MS = 20;
const SOUND_RATE = 8000;
/** Below this there is nothing to hear, whatever the rest is like. */
const SILENT_DB = -60;

/** What FFmpeg writes, in pieces of `size` bytes. A shorter rest at the end is left out. */
async function* readPieces(
	{ ffmpeg, signal }: Reading,
	args: readonly string[],
	size: number,
): AsyncGenerator<Buffer> {
	const child = spawn(
		ffmpeg,
		[
			"-hide_banner",
			"-loglevel",
			"error",
			"-nostdin",
			"-threads",
			String(Math.max(2, Math.floor(os.availableParallelism() / 2))),
			...args,
			"pipe:1",
		],
		{ stdio: ["ignore", "pipe", "pipe"], windowsHide: true, signal },
	);
	let problem = "";
	child.stderr.setEncoding("utf8").on("data", (text: string) => {
		problem = (problem + text).slice(-2000);
	});
	const ended = new Promise<number | null>((resolve, reject) => {
		child.once("error", reject);
		child.once("close", resolve);
	});
	ended.catch(() => undefined);
	try {
		let rest: Buffer = Buffer.alloc(0);
		for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
			rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
			let at = 0;
			for (; rest.length - at >= size; at += size) yield rest.subarray(at, at + size);
			rest = rest.subarray(at);
		}
		const code = await ended;
		if (code) throw new Error(problem.trim() || `FFmpeg stopped with code ${code}.`);
	} finally {
		child.kill();
	}
}

/** Whether one picture shows something else than the other. */
export function hasChanged(before: Uint8Array, now: Uint8Array): boolean {
	let changed = 0;
	for (let i = 0; i < now.length; i++) {
		const by = now[i] - before[i];
		if ((by > NOTICEABLE || by < -NOTICEABLE) && ++changed > SMALL_CHANGE) return true;
	}
	return false;
}

/** When the picture of a video stands still. */
export async function findStillPicture(
	reading: Reading,
	videoPath: string,
	durationMs: number,
	onProgress?: (done: number) => void,
): Promise<Span[]> {
	const still: Span[] = [];
	const add = (startMs: number, endMs: number) => {
		if (endMs - startMs >= SHORTEST_STILL_MS) still.push({ startMs, endMs });
	};
	const pictures = readPieces(
		reading,
		[
			"-copyts",
			"-i",
			videoPath,
			"-map",
			"0:v:0",
			"-vf",
			// A recording adds no frames while nothing changes. An even rate repeats the last one.
			`fps=${RATE}:start_time=0:eof_action=pass,scale=${WIDTH}:${HEIGHT}:flags=area,format=gray`,
			"-f",
			"rawvideo",
		],
		WIDTH * HEIGHT,
	);
	let first: Uint8Array | null = null;
	let since = 0;
	let index = 0;
	for await (const picture of pictures) {
		const ms = (index++ * 1000) / RATE;
		if (!first || hasChanged(first, picture)) {
			if (first) add(since, ms - 1000 / RATE);
			first = Uint8Array.from(picture);
			since = ms;
		}
		if (index % (RATE * 2) === 0) onProgress?.(Math.min(1, ms / Math.max(1, durationMs)));
	}
	// The last picture stays until the end.
	if (first) add(since, Math.max((index * 1000) / RATE, durationMs));
	return still;
}

/** How loud a sound file or a video's sound is over time, in decibels. */
export async function readLevels(reading: Reading, soundPath: string): Promise<Float32Array> {
	const samples = (SOUND_RATE * LEVEL_MS) / 1000;
	const levels: number[] = [];
	const pieces = readPieces(
		reading,
		[
			"-copyts",
			"-i",
			soundPath,
			"-map",
			"0:a:0",
			"-af",
			// Silence where the file has none of its own, so that the times are right.
			"aresample=async=1:first_pts=0",
			"-ac",
			"1",
			"-ar",
			String(SOUND_RATE),
			"-f",
			"s16le",
		],
		samples * 2,
	);
	for await (const piece of pieces) {
		let power = 0;
		for (let at = 0; at < piece.length; at += 2) power += (piece.readInt16LE(at) / 32768) ** 2;
		levels.push(power ? Math.max(-100, 10 * Math.log10(power / samples)) : -100);
	}
	return Float32Array.from(levels);
}

/** Shorter pauses belong to a sentence. */
const SHORTEST_PAUSE_MS = 350;
/** A shorter noise is a click, not a word. */
const SHORTEST_SOUND_MS = 60;
/** Words start and end softly. */
const AROUND_MS = 80;

/** When there is something to hear, as phrases with pauses in between. */
export function findPhrases(levels: Float32Array): Span[] {
	const audible = levels.filter((level) => level > SILENT_DB).sort();
	if (!audible.length) return [];
	const at = (share: number, from: Float32Array) =>
		from[Math.min(from.length - 1, Math.floor(share * from.length))];
	const loud = at(0.95, audible);
	const floor = at(0.1, Float32Array.from(levels).sort());
	// Well below the voice and above the room, but music never counts as a pause.
	const limit = Math.max(SILENT_DB, Math.min(Math.max(loud - 25, floor + 6), loud - 12));
	const sounds: Span[] = [];
	for (let i = 0; i < levels.length; ) {
		if (levels[i] <= limit) {
			i++;
			continue;
		}
		const start = i;
		while (i < levels.length && levels[i] > limit) i++;
		const span = { startMs: start * LEVEL_MS, endMs: i * LEVEL_MS };
		const last = sounds[sounds.length - 1];
		if (last && span.startMs - last.endMs < SHORTEST_PAUSE_MS) last.endMs = span.endMs;
		else sounds.push(span);
	}
	return sounds
		.filter(({ startMs, endMs }) => endMs - startMs >= SHORTEST_SOUND_MS)
		.map(({ startMs, endMs }) => ({
			startMs: Math.max(0, startMs - AROUND_MS),
			endMs: Math.min(levels.length * LEVEL_MS, endMs + AROUND_MS),
		}));
}

/** Someone who speaks makes pauses. Music goes on, or at least for longer than any sentence. */
export function isVoice(phrases: readonly Span[]): boolean {
	if (phrases.length < 2) return false;
	const lengths = phrases.map(({ startMs, endMs }) => endMs - startMs).sort((a, b) => a - b);
	const all = phrases[phrases.length - 1].endMs - phrases[0].startMs;
	const spoken = lengths.reduce((total, length) => total + length, 0);
	return lengths[Math.floor(lengths.length / 2)] <= 15_000 && spoken <= all * 0.95;
}

/** Closer than this it is the same movement. */
const SAME_MOVE_MS = 250;
/** Less than this can't be seen: about two points on a common screen. */
const NOTICEABLE_MOVE = 0.0015;

/** When the pointer moves. It isn't in the picture, because the editor draws it. */
export function findPointerMoves(
	samples: readonly { timeMs: number; cx: number; cy: number }[],
): Span[] {
	const moves: Span[] = [];
	let at = samples[0];
	for (const [index, sample] of samples.entries()) {
		if (Math.hypot(sample.cx - at.cx, sample.cy - at.cy) < NOTICEABLE_MOVE) continue;
		const move = { startMs: samples[index - 1].timeMs, endMs: sample.timeMs };
		const last = moves[moves.length - 1];
		if (last && move.startMs - last.endMs < SAME_MOVE_MS) last.endMs = move.endMs;
		else moves.push(move);
		at = sample;
	}
	return moves;
}

/** What is left of `spans` outside the others, if it is long enough to matter. */
export function leaveOut(spans: readonly Span[], others: readonly Span[]): Span[] {
	const sorted = [...others].sort((a, b) => a.startMs - b.startMs);
	return spans
		.flatMap((span) => {
			const left: Span[] = [];
			let { startMs } = span;
			for (const other of sorted) {
				if (other.endMs <= startMs) continue;
				if (other.startMs >= span.endMs) break;
				if (other.startMs > startMs) left.push({ startMs, endMs: other.startMs });
				startMs = other.endMs;
			}
			if (startMs < span.endMs) left.push({ startMs, endMs: span.endMs });
			return left;
		})
		.filter(({ startMs, endMs }) => endMs - startMs >= SHORTEST_STILL_MS);
}
