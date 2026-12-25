import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveCamera } from "../../src/shared/live";
import type { CameraDevice } from "./cameraDevice";

const ffmpeg = createRequire(import.meta.url)("ffmpeg-static") as string;
const desk = vi.hoisted(() => ({
	device: null as CameraDevice | null,
	isWatched: false,
	ffmpeg: "",
}));
vi.mock("../ipc/ffmpeg/binary", () => ({ getFfmpegBinaryPath: async () => desk.ffmpeg }));
vi.mock("./cameraDevice", () => ({
	findCamera: async () => desk.device,
	isWatched: async () => desk.isWatched,
}));

const { cameraArguments, feedPictures, followCamera } = await import("./camera");

const SIZE = { width: 64, height: 36 };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const plain = (red: number, green: number, blue: number, { width, height } = SIZE) => {
	const picture = new Uint8Array(width * height * 4);
	for (let at = 0; at < picture.length; at += 4) picture.set([red, green, blue, 255], at);
	return picture;
};

describe("the camera", () => {
	let folder: string;
	beforeEach(async () => {
		folder = await fs.mkdtemp(path.join(os.tmpdir(), "showrun-camera-"));
		desk.ffmpeg = ffmpeg;
		desk.isWatched = false;
		desk.device = {
			path: path.join(folder, "video10"),
			name: "Showrun Camera",
			isBusy: false,
			size: null,
		};
	});
	afterEach(() => fs.rm(folder, { recursive: true, force: true }));

	/** The real FFmpeg, with the pictures it makes of what it gets. */
	function useFfmpeg() {
		const child = spawn(
			ffmpeg,
			cameraArguments(["-f", "rawvideo", "-flush_packets", "1", "pipe:1"], SIZE),
			{ stdio: ["pipe", "pipe", "inherit"] },
		);
		const bytes = SIZE.width * SIZE.height * 1.5;
		const seen: number[] = [];
		let rest = Buffer.alloc(0);
		child.stdout.on("data", (chunk) => {
			rest = Buffer.concat([rest, chunk]);
			for (; rest.length >= bytes; rest = rest.subarray(bytes)) seen.push(rest[0]);
		});
		const end = async () => {
			child.stdin.end();
			await new Promise((resolve) => child.once("close", resolve));
		};
		return { child, seen, end };
	}

	it("gets every picture at once, not only when the next one comes", async () => {
		const { child, seen, end } = useFfmpeg();
		for (const [index, { brightness, shown }] of [
			{ brightness: 0, shown: 16 },
			{ brightness: 255, shown: 235 },
			{ brightness: 0, shown: 16 },
		].entries()) {
			child.stdin.write(plain(brightness, brightness, brightness));
			await vi.waitFor(() => expect(seen).toHaveLength(index + 1), 5000);
			expect(seen[index]).toBe(shown);
		}
		await end();
	});

	it("gets the last picture again and again", async () => {
		const { child, seen, end } = useFfmpeg();
		const pictures = feedPictures(child);
		pictures.show(plain(255, 255, 255));
		await vi.waitFor(() => expect(seen.length).toBeGreaterThan(2), 5000);
		pictures.stop();
		expect(new Set(seen)).toEqual(new Set([235]));
		await end();
	});

	/** An FFmpeg that says when it begins and ends, because there is no camera here. */
	async function useStandIn(script: string) {
		desk.ffmpeg = path.join(folder, "ffmpeg");
		await fs.writeFile(desk.ffmpeg, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
	}
	const sizeOf = 'echo "$*" | sed "s/.*-video_size \\([^ ]*\\).*/\\1/"';
	const log = () =>
		fs.readFile(path.join(folder, "log"), "utf8").then(
			(text) => text.trim().split("\n"),
			() => [],
		);

	function follow() {
		const told: (LiveCamera | null)[] = [];
		const needsSetup = vi.fn();
		const failed = vi.fn();
		const camera = followCamera({ tell: (now) => told.push(now), needsSetup, failed });
		return { camera, told, needsSetup, failed };
	}

	it.skipIf(process.platform === "win32")(
		"has one program at a time, whatever someone chooses",
		async () => {
			await useStandIn(
				`echo "begins $(${sizeOf})" >> ${folder}/log
				wc -c > /dev/null; sleep 0.1; echo ends >> ${folder}/log`,
			);
			const { camera, told, failed } = follow();
			const small = { ...SIZE, isForCalls: true };
			await camera.want(small);
			expect(told).toEqual([{ name: "Showrun Camera", ...SIZE }]);
			camera.show(plain(1, 2, 3));
			camera.show("not a picture");
			await vi.waitFor(async () => expect(await log()).toHaveLength(1));
			void camera.want(small);
			void camera.want(null);
			await camera.want({ width: 128, height: 72, isForCalls: false });
			await vi.waitFor(async () => expect(await log()).toHaveLength(3));
			await camera.want(null);
			await vi.waitFor(async () =>
				expect((await log()).map((line) => line.trim())).toEqual([
					"begins 64x36",
					"ends",
					"begins 128x72",
					"ends",
				]),
			);
			expect(told.at(-1)).toBeNull();
			expect(failed).not.toHaveBeenCalled();
		},
	);

	it.skipIf(process.platform === "win32")("goes on, black, while a call watches", async () => {
		// Writes how bright each picture is, and the size it was started with.
		await useStandIn(
			`${sizeOf} >> ${folder}/log
			while [ "$(head -c 9216 | tee ${folder}/last | wc -c)" = 9216 ]; do
				od -An -tu1 -N1 ${folder}/last | tr -d ' ' >> ${folder}/log
			done; echo ends >> ${folder}/log`,
		);
		const { camera, told, failed } = follow();
		await camera.want({ ...SIZE, isForCalls: true });
		camera.show(plain(255, 255, 255));
		await vi.waitFor(async () => expect((await log()).at(-1)).toBe("255"));
		desk.isWatched = true;
		await camera.want(null);
		expect(told.at(-1)).toBeNull();
		await vi.waitFor(async () => expect((await log()).at(-1)).toBe("0"));
		// Nothing that comes late may be seen.
		camera.show(plain(255, 255, 255));
		await wait(300);
		expect((await log()).at(-1)).toBe("0");
		// Another size would have to begin anew, and the call wouldn't notice.
		await camera.want({ width: 128, height: 72, isForCalls: false });
		expect(told.at(-1)).toEqual({ name: "Showrun Camera", ...SIZE });
		camera.show(plain(255, 255, 255));
		await vi.waitFor(async () => expect((await log()).at(-1)).toBe("255"));
		desk.isWatched = false;
		await camera.want(null);
		await vi.waitFor(async () => expect((await log()).at(-1)).toBe("ends"));
		expect((await log()).filter((line) => /x|ends/.test(line))).toEqual(["64x36", "ends"]);
		expect(failed).not.toHaveBeenCalled();
	});

	it.skipIf(process.platform === "win32")(
		"has the size that the camera is stuck with",
		async () => {
			await useStandIn(`echo "$*" >> ${folder}/log; wc -c > /dev/null`);
			desk.device!.size = { width: 32, height: 32 };
			const { camera, told } = follow();
			await camera.want({ ...SIZE, isForCalls: true });
			await vi.waitFor(async () => expect((await log())[0]).toContain("-video_size 32x32"));
			expect(told).toEqual([{ name: "Showrun Camera", width: 32, height: 32 }]);
			await camera.want(null);
		},
	);

	it.skipIf(process.platform === "win32")("says why it has ended", async () => {
		await useStandIn('echo "Device or resource busy" >&2; exit 1');
		const { camera, told, failed } = follow();
		await camera.want({ ...SIZE, isForCalls: true });
		await vi.waitFor(() =>
			expect(failed).toHaveBeenCalledWith("Device or resource busy", desk.device),
		);
		expect(told.at(-1)).toBeNull();
	});

	it("needs a device", async () => {
		desk.device = null;
		const { camera, told, needsSetup } = follow();
		await camera.want({ ...SIZE, isForCalls: true });
		expect(needsSetup).toHaveBeenCalledTimes(1);
		expect(told).toEqual([]);
	});
});
