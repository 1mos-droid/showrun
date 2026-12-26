import { type ChildProcess, spawn } from "node:child_process";
import type { LiveCamera } from "../../src/shared/live";
import { LIVE_FPS } from "../../src/shared/live";
import { getFfmpegBinaryPath } from "../ipc/ffmpeg/binary";
import { type CameraDevice, findCamera, isWatched } from "./cameraDevice";

// Feeds a camera that calls and OBS can choose. FFmpeg knows how to talk to it;
// it gets the pictures as they are, so nothing has to be compressed.

type Size = { width: number; height: number };

/** Who joins later has to see something at once, also when nothing moves. */
const REPEAT_AFTER_MS = 100;
const CLOSES_WITHIN_MS = 1500;
const LOOKS_FOR_CALLS_EVERY_MS = 3000;

export const cameraArguments = (output: readonly string[], { width, height }: Size) => [
	...["-hide_banner", "-loglevel", "error", "-threads", "1"],
	...["-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${width}x${height}`],
	...["-framerate", String(LIVE_FPS), "-i", "pipe:0"],
	// With more threads, each picture would only come out once the next one is there.
	...["-pix_fmt", "yuv420p", "-threads", "1", ...output],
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

type Feed = {
	device: CameraDevice;
	size: Size;
	pid: number | undefined;
	show(picture: Uint8Array): void;
	close(): Promise<void>;
};

async function openFeed(
	device: CameraDevice,
	size: Size,
	onEnd: (problem: string) => void,
): Promise<Feed> {
	const child = spawn(
		await getFfmpegBinaryPath(),
		cameraArguments(["-f", "v4l2", device.path], size),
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
		device,
		size,
		pid: child.pid,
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

/**
 * Has a camera for as long as someone wants one, in the size they want.
 *
 * A call that watches the camera stays with the last picture for good once
 * nothing feeds it any more. So for as long as one does, the camera goes on: with
 * a black picture when it isn't wanted, and in the size that it already has.
 */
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
	let isShown = false;
	/** Two programs can't feed one camera, so the last one has to be gone. */
	let free: Promise<unknown> = Promise.resolve();

	function close() {
		if (!feed) return;
		free = feed.close();
		feed = null;
	}
	function setShown(now: boolean) {
		isShown = now;
		parts.tell(now && feed ? { name: feed.device.name, ...feed.size } : null);
	}
	/** Nobody may see the last picture any longer than they have to. */
	async function rest(mine: number) {
		while (feed && mine === turn) {
			const { device, size, pid } = feed;
			feed.show(new Uint8Array(size.width * size.height * 4));
			const goesOn = await isWatched(device.path, pid);
			if (mine !== turn) return;
			if (!goesOn) return close();
			await new Promise((resolve) => setTimeout(resolve, LOOKS_FOR_CALLS_EVERY_MS).unref());
		}
	}

	return {
		/** With null, nobody wants one. Calls need a camera that can't also be fed. */
		async want(wish: (Size & { isForCalls: boolean }) | null) {
			const mine = ++turn;
			if (!wish) {
				if (isShown) setShown(false);
				void rest(mine);
				return;
			}
			if (feed) {
				const { device, size, pid } = feed;
				const isRight = size.width === wish.width && size.height === wish.height;
				const staysOpen = isRight || (await isWatched(device.path, pid));
				if (mine !== turn) return;
				if (feed && staysOpen) return setShown(true);
				close();
				if (isShown) setShown(false);
			}
			await free;
			const device = await findCamera(wish);
			if (mine !== turn) return;
			if (!device) return parts.needsSetup();
			const { width, height } = device.size ?? wish;
			const opened = await openFeed(device, { width, height }, (problem) => {
				if (feed !== opened) return;
				feed = null;
				if (!isShown) return;
				setShown(false);
				parts.failed(problem, device);
			});
			if (mine !== turn) {
				free = opened.close();
				return;
			}
			feed = opened;
			setShown(true);
		},
		show(picture: unknown) {
			if (!isShown || !feed || !(picture instanceof Uint8Array)) return;
			const { width, height } = feed.size;
			if (picture.byteLength === width * height * 4) feed.show(picture);
		},
	};
}
