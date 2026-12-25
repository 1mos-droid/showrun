import { type ChildProcess, spawn } from "node:child_process";
import type { LiveCamera } from "../../src/shared/live";
import { LIVE_FPS } from "../../src/shared/live";
import { getFfmpegBinaryPath } from "../ipc/ffmpeg/binary";
import { type CameraDevice, findCamera } from "./cameraDevice";

// Feeds a camera that calls and OBS can choose. FFmpeg knows how to talk to it;
// it gets the pictures as they are, so nothing has to be compressed.

type Size = { width: number; height: number };

/** Who joins later has to see something at once, also when nothing moves. */
const REPEAT_AFTER_MS = 100;
const CLOSES_WITHIN_MS = 1500;

export const cameraArguments = (
	output: readonly string[],
	{ width, height }: Size,
	shown: Size = { width, height },
) => [
	...["-hide_banner", "-loglevel", "error", "-fflags", "nobuffer"],
	...["-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${width}x${height}`],
	...["-framerate", String(LIVE_FPS), "-i", "pipe:0"],
	...(shown.width === width && shown.height === height
		? []
		: [
				"-vf",
				`scale=${shown.width}:${shown.height}:force_original_aspect_ratio=decrease,` +
					`pad=${shown.width}:${shown.height}:-1:-1`,
			]),
	...["-pix_fmt", "yuv420p", ...output],
];

/** Writes pictures to a program that reads them, always the newest one. */
export function feedPictures(child: ChildProcess) {
	const { stdin } = child;
	let picture: Uint8Array | null = null;
	let isNew = false;
	let isWriting = false;
	let writtenAtMs = 0;

	function write() {
		if (isWriting || !picture || !stdin?.writable) return;
		isWriting = true;
		isNew = false;
		writtenAtMs = Date.now();
		stdin.write(picture, () => {
			isWriting = false;
			if (isNew) write();
		});
	}
	const timer = setInterval(() => {
		if (Date.now() - writtenAtMs >= REPEAT_AFTER_MS) write();
	}, REPEAT_AFTER_MS / 2);

	return {
		show(next: Uint8Array) {
			picture = next;
			isNew = true;
			write();
		},
		stop: () => clearInterval(timer),
	};
}

type Feed = { show(picture: Uint8Array): void; close(): Promise<void> };

async function openFeed(
	device: CameraDevice,
	size: Size,
	onEnd: (problem: string) => void,
): Promise<Feed> {
	const child = spawn(
		await getFfmpegBinaryPath(),
		cameraArguments(["-f", "v4l2", device.path], size, device.size ?? size),
		{ stdio: ["pipe", "ignore", "pipe"] },
	);
	const pictures = feedPictures(child);
	let isClosing = false;
	let words = "";
	child.stderr.on("data", (chunk) => {
		words = (words + chunk).slice(-2000);
	});
	child.stdin.on("error", () => undefined);
	const ended = new Promise<void>((resolve) => {
		const end = (problem: string) => {
			pictures.stop();
			resolve();
			if (!isClosing) onEnd(problem);
			isClosing = true;
		};
		child.once("error", (error) => end(error.message));
		child.once("close", () => end(words.trim()));
	});
	return {
		show: pictures.show,
		close() {
			isClosing = true;
			pictures.stop();
			child.stdin.end();
			const timer = setTimeout(() => child.kill("SIGKILL"), CLOSES_WITHIN_MS);
			return ended.finally(() => clearTimeout(timer));
		},
	};
}

/** Has a camera for as long as someone wants one, in the size they want. */
export function followCamera(parts: {
	/** Which camera shows the picture now. */
	tell(camera: LiveCamera | null): void;
	/** There is no camera on this computer yet. */
	needsSetup(): void;
	/** It ended by itself, perhaps because another program feeds the same camera. */
	failed(problem: string, device: CameraDevice): void;
}) {
	let turn = 0;
	let feed: Feed | null = null;
	let bytes = 0;
	/** Two programs can't feed one camera, so the last one has to be gone. */
	let free: Promise<unknown> = Promise.resolve();

	function close() {
		if (!feed) return;
		free = feed.close();
		feed = null;
		parts.tell(null);
	}

	return {
		/** With null, nobody wants one. Calls need a camera that can't also be fed. */
		async want(wish: (Size & { isForCalls: boolean }) | null) {
			const mine = ++turn;
			close();
			if (!wish) return;
			await free;
			const device = await findCamera(wish);
			if (mine !== turn) return;
			if (!device) return parts.needsSetup();
			const { width, height } = wish;
			const opened = await openFeed(device, wish, (problem) => {
				if (feed !== opened) return;
				feed = null;
				parts.tell(null);
				parts.failed(problem, device);
			});
			if (mine !== turn) {
				free = opened.close();
				return;
			}
			feed = opened;
			bytes = width * height * 4;
			parts.tell({ name: device.name, width, height, ...device.size });
		},
		show(picture: unknown) {
			if (picture instanceof Uint8Array && picture.byteLength === bytes) feed?.show(picture);
		},
	};
}
