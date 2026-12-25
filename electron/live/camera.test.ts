import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveCamera } from "../../src/shared/live";

const ffmpeg = createRequire(import.meta.url)("ffmpeg-static") as string;
const desk = vi.hoisted(() => ({
	device: null as { path: string; name: string; isBusy: boolean } | null,
	ffmpeg: "",
}));
vi.mock("../ipc/ffmpeg/binary", () => ({ getFfmpegBinaryPath: async () => desk.ffmpeg }));
vi.mock("./cameraDevice", () => ({ findCamera: async () => desk.device }));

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
		desk.device = {
			path: path.join(folder, "video10"),
			name: "Showrun Camera",
			isBusy: false,
			size: null,
		};
	});
	afterEach(() => fs.rm(folder, { recursive: true, force: true }));

	it("gets every picture at once, and the last one again and again", async () => {
		const child = spawn(ffmpeg, cameraArguments(["-f", "rawvideo", "pipe:1"], SIZE), {
			stdio: ["pipe", "pipe", "inherit"],
		});
		const bytes = SIZE.width * SIZE.height * 1.5;
		const seen: { atMs: number; brightness: number }[] = [];
		let rest = Buffer.alloc(0);
		child.stdout.on("data", (chunk) => {
			rest = Buffer.concat([rest, chunk]);
			for (; rest.length >= bytes; rest = rest.subarray(bytes))
				seen.push({ atMs: Date.now(), brightness: rest[0] });
		});
		const pictures = feedPictures(child);
		pictures.show(plain(0, 0, 0));
		await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0), 5000);
		await wait(400);
		expect(seen.length).toBeGreaterThan(2);
		const changedAtMs = Date.now();
		pictures.show(plain(255, 255, 255));
		await vi.waitFor(() => expect(seen.at(-1)?.brightness).toBe(235), 2000);
		const first = seen.find(({ brightness }) => brightness === 235);
		// Nothing in between may collect pictures, or people would see everything late.
		expect(first!.atMs - changedAtMs).toBeLessThan(120);
		pictures.stop();
		child.stdin.end();
		await new Promise((resolve) => child.once("close", resolve));
	});

	/** An FFmpeg that says when it begins and ends, because there is no camera here. */
	async function useStandIn(script: string) {
		desk.ffmpeg = path.join(folder, "ffmpeg");
		await fs.writeFile(desk.ffmpeg, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
	}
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
				`echo "begins $*" | grep -o "begins\\|[0-9][0-9]*x[0-9]*" | tr '\\n' ' ' >> ${folder}/log
				echo >> ${folder}/log; wc -c > /dev/null; sleep 0.1; echo ends >> ${folder}/log`,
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

	it.skipIf(process.platform === "win32")("fits into what a call still watches", async () => {
		await useStandIn(`echo "$*" >> ${folder}/log; wc -c > /dev/null`);
		desk.device!.size = { width: 32, height: 32 };
		const { camera, told } = follow();
		await camera.want({ ...SIZE, isForCalls: true });
		await vi.waitFor(async () => expect((await log())[0]).toContain("scale=32:32"));
		expect(told).toEqual([{ name: "Showrun Camera", width: 32, height: 32 }]);
		await camera.want(null);
		const { stdout, status } = spawnSync(
			ffmpeg,
			cameraArguments(["-f", "rawvideo", "pipe:1"], SIZE, desk.device!.size),
			// FFmpeg only looks at the first one.
			{ input: Buffer.concat([plain(255, 255, 255), plain(255, 255, 255)]) },
		);
		expect(status).toBe(0);
		// The picture is as wide as it can be, with a black stripe above and below.
		expect([stdout.length, stdout[0], stdout[32 * 16]]).toEqual([32 * 32 * 1.5, 16, 235]);
	});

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
