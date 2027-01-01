import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BrowserWindow, ipcMain } from "electron";
import type { FilmPlan, Score } from "../../src/shared/film";
import { getFfmpegBinaryPath } from "../ipc/ffmpeg/binary";
import { rememberApprovedLocalReadPath } from "../ipc/project/manager";
import { openPage, PAGE_PREFERENCES } from "../windowPage";
import type { PlannedFilm } from "./planFilm";

// Has a hidden window draw the pictures of a film, and FFmpeg make a file of them.

/** A picture on a slow computer can take a few seconds. A minute means it is stuck. */
const PICTURE_MS = 60_000;

type Drawing = {
	plan: FilmPlan;
	/** Which pictures of the film to draw, in order. */
	frames: readonly number[];
	/** What to play, and who wants it. It comes before the pictures. */
	sound?: { score: Score; onSound(wav: Buffer): Promise<void> };
	/** Gives a promise when it has to wait. */
	onPicture(picture: Buffer, index: number): Promise<void> | void;
	signal?: AbortSignal;
};

/** Draws pictures in a window of its own, which nobody sees. */
async function drawPictures({ plan, frames, sound, onPicture, signal }: Drawing): Promise<void> {
	signal?.throwIfAborted();
	for (const { path: file } of plan.sources) await rememberApprovedLocalReadPath(file, false);
	const window = new BrowserWindow({
		show: false,
		width: 320,
		height: 180,
		skipTaskbar: true,
		webPreferences: { ...PAGE_PREFERENCES, backgroundThrottling: false },
	});
	const { webContents } = window;
	const channels = ["film-plan", "film-sound", "film-picture", "film-end"] as const;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stop: () => void = () => undefined;
	try {
		await new Promise<void>((resolve, reject) => {
			stop = () => reject(new Error("Stopped."));
			signal?.addEventListener("abort", stop, { once: true });
			const wait = () => {
				clearTimeout(timer);
				timer = setTimeout(
					() => reject(new Error("Drawing the film got stuck.")),
					PICTURE_MS,
				);
			};
			wait();
			webContents.once("render-process-gone", () =>
				reject(new Error("The window that draws the film crashed.")),
			);
			window.once("closed", () => reject(new Error("The film's window was closed.")));
			const answer = <T>(channel: string, give: (...values: never[]) => T) =>
				ipcMain.handle(channel, (event, ...values) => {
					if (event.sender !== webContents)
						throw new Error("This isn't the film's window.");
					wait();
					return give(...(values as never[]));
				});
			answer("film-plan", () => ({ plan, frames, score: sound?.score }));
			answer("film-sound", async (wav: Uint8Array) => {
				await sound?.onSound(Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength));
			});
			answer("film-picture", async (index: number, picture: Uint8Array) => {
				if (picture.byteLength !== plan.width * plan.height * 4)
					throw new Error("A picture of the film has the wrong size.");
				await onPicture(
					Buffer.from(picture.buffer, picture.byteOffset, picture.byteLength),
					index,
				);
				wait();
			});
			answer("film-end", (problem?: string) => {
				if (problem) reject(new Error(problem));
				else resolve();
			});
			openPage(window, "film").catch(reject);
		});
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", stop);
		for (const channel of channels) ipcMain.removeHandler(channel);
		if (!window.isDestroyed()) window.destroy();
	}
}

/** FFmpeg with raw pictures coming in. What it makes appears only when it is whole. */
async function startEncoder(plan: FilmPlan, inputs: string[], outputs: string[], target: string) {
	const ffmpeg = await getFfmpegBinaryPath();
	const ending = path.extname(target);
	const part = `${target.slice(0, -ending.length)}.${randomUUID().slice(0, 8)}.part${ending}`;
	const size = `${plan.width}x${plan.height}`;
	const raw = [
		"-f",
		"rawvideo",
		"-pix_fmt",
		"rgba",
		"-s",
		size,
		"-r",
		String(plan.fps),
		"-i",
		"pipe:0",
	];
	const program = spawn(
		ffmpeg,
		[
			"-nostdin",
			"-hide_banner",
			"-loglevel",
			"error",
			"-y",
			...raw,
			...inputs,
			...outputs,
			part,
		],
		{ stdio: ["pipe", "ignore", "pipe"], windowsHide: true },
	);
	let said = "";
	program.stderr.on("data", (text) => {
		said = `${said}${text}`.slice(-2000);
	});
	// A write after it ended would otherwise end Showrun as well.
	program.stdin.on("error", () => undefined);
	const ended = new Promise<number | null>((resolve) => {
		program.once("error", () => resolve(null));
		program.once("close", resolve);
	});
	// The program can end before anyone waits for this.
	const cleanUp = () => rmSync(part, { force: true });
	process.once("exit", cleanUp);
	const problem = () =>
		new Error(
			/No space left/i.test(said)
				? "There is no space left for the film."
				: `FFmpeg couldn't make the film.${said ? ` It said: ${said.trim().split("\n").pop()}` : ""}`,
		);
	return {
		async write(picture: Buffer) {
			if (program.exitCode !== null) throw problem();
			if (program.stdin.write(picture)) return;
			await Promise.race([
				new Promise<void>((resolve) => program.stdin.once("drain", resolve)),
				ended.then(() => undefined),
			]);
			if (program.exitCode !== null) throw problem();
		},
		async finish() {
			program.stdin.end();
			if ((await ended) !== 0) throw problem();
			await fs.rename(part, target);
			process.removeListener("exit", cleanUp);
		},
		async close() {
			if (program.exitCode === null) program.kill("SIGKILL");
			await ended;
			await fs.rm(part, { force: true });
			process.removeListener("exit", cleanUp);
		},
	};
}

/** The film's colours as video players expect them, which is not how recordings come. */
const COLORS = "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p";
const COLOR_TAGS = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"];

/** Showrun's sounds, over the music that someone brought. */
const soundFilter = (seconds: number) =>
	`[1:a]aresample=48000,loudnorm=I=-16:TP=-2:LRA=11,aresample=48000,afade=t=out:st=${Math.max(0, seconds - 1.2)}:d=1.2,atrim=0:${seconds},apad=whole_dur=${seconds}[song];[song][2:a]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.89:level=0[sound]`;

/** Makes the film as an MP4. */
export async function makeFilm(
	{ plan, score }: PlannedFilm,
	target: string,
	options: { song?: string; onProgress?: (share: number) => void; signal?: AbortSignal } = {},
): Promise<void> {
	const { song, onProgress, signal } = options;
	if (plan.sources.some((source) => path.resolve(source.path) === path.resolve(target)))
		throw new Error("That is the recording of a demo. Choose another name for the film.");
	const folder = await fs.mkdtemp(path.join(os.tmpdir(), "showrun-film-"));
	const sounds = path.join(folder, "sounds.wav");
	const withSong = [
		"-filter_complex",
		soundFilter(score.seconds),
		"-map",
		"0:v",
		"-map",
		"[sound]",
	];
	let encoder: Awaited<ReturnType<typeof startEncoder>> | undefined;
	try {
		await drawPictures({
			plan,
			sound: {
				score,
				async onSound(wav) {
					await fs.writeFile(sounds, wav);
					encoder = await startEncoder(
						plan,
						[...(song ? ["-i", song] : []), "-i", sounds],
						[
							...(song ? withSong : []),
							...[
								"-vf",
								COLORS,
								"-c:v",
								"libx264",
								"-preset",
								"medium",
								"-crf",
								"18",
							],
							...COLOR_TAGS,
							...["-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart"],
						],
						target,
					);
				},
			},
			frames: Array.from({ length: plan.frames }, (_, index) => index),
			async onPicture(picture, index) {
				await encoder?.write(picture);
				onProgress?.((index + 1) / plan.frames);
			},
			signal,
		});
		if (!encoder) throw new Error("The film has no sound.");
		await encoder.finish();
	} finally {
		await encoder?.close();
		await fs.rm(folder, { recursive: true, force: true });
	}
}

/** When each scene is worth a look, as shares of its length or moments in it. */
export function momentsToLookAt({ scenes, fps, frames }: FilmPlan): number[] {
	const clip = (at: number) => Math.max(0, Math.min(frames - 1, Math.round(at * fps)));
	return scenes.flatMap((scene) => {
		const { start, length } = scene;
		switch (scene.kind) {
			case "reveal":
				return [
					clip(start + scene.turn * 0.6),
					clip(start + mixed(scene.turn, length, 0.7)),
				];
			case "step":
				return scene.press === undefined
					? [clip(start + length * 0.75)]
					: [
							clip(start + scene.press - 0.12),
							clip(start + mixed(scene.press, length, 0.75)),
						];
			default:
				return [clip(start + length * 0.75)];
		}
	});
}
const mixed = (from: number, to: number, share: number) => from + (to - from) * share;

const COLUMNS = 3;

/** One picture with every scene of the film on it, to look at before making it. */
export async function pictureFilm(
	{ plan }: PlannedFilm,
	target: string,
	options: { onProgress?: (share: number) => void; signal?: AbortSignal } = {},
): Promise<void> {
	const frames = momentsToLookAt(plan);
	const rows = Math.ceil(frames.length / COLUMNS);
	const encoder = await startEncoder(
		plan,
		[],
		["-vf", `scale=640:-2,tile=${COLUMNS}x${rows}:padding=8:margin=8`, "-frames:v", "1"],
		target,
	);
	try {
		let done = 0;
		await drawPictures({
			plan,
			frames,
			async onPicture(picture) {
				await encoder.write(picture);
				done++;
				options.onProgress?.(done / frames.length);
			},
			signal: options.signal,
		});
		await encoder.finish();
	} finally {
		await encoder.close();
	}
}
