import { execFile, spawn } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";

// Pictures from a finished take, in gray: enough to read what was written
// where someone clicked, and to recognise a button by how it looked.

/** One byte per pixel, dark to light. */
export type GrayPicture = { luma: Uint8Array; width: number; height: number };

/** Moments are found this precisely, in pictures per second. */
const RATE = 50;
/** Rounding to that must not show what came after the moment. */
const MARGIN_MS = 30;

const slotOf = (ms: number) => Math.floor((Math.max(0, ms - MARGIN_MS) * RATE) / 1000);

/**
 * FFmpeg's arguments for what a video shows at these moments, in order. A
 * recording adds no frames while nothing changes, so a moment gets the last
 * frame before it; asking for the frame at a time gives the next one instead.
 */
function pictureArgs(
	videoPath: string,
	slots: readonly number[],
	{ filter, output }: { filter: string; output: string[] },
) {
	const start = slots[0] / RATE;
	return [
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
			`select='${slots.map((slot) => `eq(n,${slot - slots[0]})`).join("+")}'`,
			filter,
		].join(","),
		"-fps_mode",
		"passthrough",
		"-frames:v",
		String(slots.length),
		"-f",
		"image2pipe",
		...output,
		"pipe:1",
	];
}

/** What a video shows at each of these moments, given in order. */
export async function* readPictures(
	ffmpeg: string,
	videoPath: string,
	timesMs: readonly number[],
	signal?: AbortSignal,
): AsyncGenerator<GrayPicture> {
	if (!timesMs.length) return;
	const slots = timesMs.map(slotOf);
	const child = spawn(
		ffmpeg,
		pictureArgs(videoPath, [...new Set(slots)], {
			filter: "format=gray",
			output: ["-c:v", "pgm"],
		}),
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

const runFile = promisify(execFile);

/** What a video shows at a moment, in color, as a JPEG at most this wide. */
export async function readColorPicture(
	ffmpeg: string,
	videoPath: string,
	ms: number,
	width = 960,
): Promise<Buffer> {
	const { stdout } = await runFile(
		ffmpeg,
		pictureArgs(videoPath, [slotOf(ms)], {
			filter: `scale=w='min(${width},iw)':h=-2:out_range=full,format=yuvj420p`,
			output: ["-c:v", "mjpeg", "-q:v", "4"],
		}),
		{ encoding: "buffer", maxBuffer: 16 * 1024 * 1024, timeout: 30_000, windowsHide: true },
	);
	if (!stdout.length) throw new Error("Could not read a picture from the recording");
	return stdout;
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
