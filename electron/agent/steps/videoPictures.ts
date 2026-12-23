import { spawn } from "node:child_process";
import os from "node:os";

// Pictures from a finished take, in gray: enough to read what was written
// where someone clicked, and to recognise a button by how it looked.

/** One byte per pixel, dark to light. */
export type GrayPicture = { luma: Uint8Array; width: number; height: number };

/** Moments are found this precisely, in pictures per second. */
const RATE = 50;
/** Rounding to that must not show what came after the moment. */
const MARGIN_MS = 30;

/**
 * What a video shows at each of these moments, given in order. A recording
 * adds no frames while nothing changes, so a moment gets the last frame
 * before it; asking FFmpeg for the frame at a time gives the next one instead.
 */
export async function* readPictures(
	ffmpeg: string,
	videoPath: string,
	timesMs: readonly number[],
	signal?: AbortSignal,
): AsyncGenerator<GrayPicture> {
	if (!timesMs.length) return;
	const slots = timesMs.map((ms) => Math.floor((Math.max(0, ms - MARGIN_MS) * RATE) / 1000));
	const wanted = [...new Set(slots)];
	const start = wanted[0] / RATE;
	const child = spawn(
		ffmpeg,
		[
			"-hide_banner",
			"-loglevel",
			"error",
			"-nostdin",
			"-threads",
			String(Math.max(2, Math.floor(os.availableParallelism() / 2))),
			// From the full picture before the first moment, with the video's own times.
			"-copyts",
			"-noaccurate_seek",
			"-ss",
			String(start),
			"-i",
			videoPath,
			"-map",
			"0:v:0",
			"-vf",
			[
				// An even rate repeats each frame until the next one, and the last
				// one for as long as needed. The count starts at the first moment.
				`fps=${RATE}:eof_action=pass`,
				"tpad=stop=-1:stop_mode=clone",
				`fps=${RATE}:start_time=${start}`,
				`select='${wanted.map((slot) => `eq(n,${slot - wanted[0]})`).join("+")}'`,
				"format=gray",
			].join(","),
			"-fps_mode",
			"passthrough",
			"-frames:v",
			String(wanted.length),
			"-f",
			"image2pipe",
			"-c:v",
			"pgm",
			"pipe:1",
		],
		{ stdio: ["ignore", "pipe", "pipe"], windowsHide: true, signal },
	);
	let problem = "";
	child.stderr.setEncoding("utf8").on("data", (text: string) => {
		problem = (problem + text).slice(-2000);
	});
	const failed = new Promise<never>((_, reject) => child.once("error", reject));
	failed.catch(() => undefined);
	try {
		const pictures = readPgm(child.stdout);
		for (let i = 0; i < slots.length; ) {
			const next = await Promise.race([pictures.next(), failed]);
			if (next.done)
				throw new Error(
					`Could not read a picture from the recording${problem ? `: ${problem.trim()}` : ""}`,
				);
			// Moments that fall together share one picture.
			const slot = slots[i];
			for (; slots[i] === slot; i++) yield next.value;
		}
	} finally {
		child.kill();
	}
}

/** Takes a stream of binary PGM files apart. */
async function* readPgm(chunks: AsyncIterable<Buffer>): AsyncGenerator<GrayPicture> {
	let header = "";
	let picture: GrayPicture | null = null;
	let filled = 0;
	for await (const chunk of chunks) {
		for (let at = 0; at < chunk.length; ) {
			if (!picture) {
				header += String.fromCharCode(chunk[at++]);
				const size = /^P5\s(\d+) (\d+)\s255\s$/.exec(header);
				if (!size) continue;
				const [width, height] = [Number(size[1]), Number(size[2])];
				picture = { luma: new Uint8Array(width * height), width, height };
				header = "";
				filled = 0;
				continue;
			}
			const part = chunk.subarray(at, at + picture.luma.length - filled);
			picture.luma.set(part, filled);
			filled += part.length;
			at += part.length;
			if (filled < picture.luma.length) continue;
			yield picture;
			picture = null;
		}
	}
}
