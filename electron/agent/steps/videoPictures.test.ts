import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readColorPicture, readPictures } from "./videoPictures";

const ffmpeg = createRequire(import.meta.url)("ffmpeg-static") as string | null;
const hasFfmpeg = Boolean(ffmpeg && fs.existsSync(ffmpeg));

describe.skipIf(!hasFfmpeg)("pictures from a video", () => {
	const program = ffmpeg as string;
	let dir: string;
	let video: string;

	beforeAll(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "pictures-"));
		video = path.join(dir, "take.mp4");
		// Black at 0.2 s, dark gray at 1 s, light gray at 5 s: three frames in all, as
		// in a recording of a still screen, and only the first is a full picture.
		const level = "if(lt(T,1),16,if(lt(T,5),80,190))";
		execFileSync(program, [
			...["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i"],
			`color=black:size=64x48:rate=25:duration=6,geq=lum='${level}':cb=128:cr=128`,
			...["-vf", "select='eq(n,5)+eq(n,25)+eq(n,125)'", "-fps_mode", "vfr", "-copyts"],
			...["-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "250", "-bf", "0", video],
		]);
	});
	afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

	const toArray = async <T>(items: AsyncIterable<T>) => {
		const list: T[] = [];
		for await (const item of items) list.push(item);
		return list;
	};
	const middle = async (...timesMs: number[]) => {
		const seen: number[] = [];
		for await (const { luma, width, height } of readPictures(program, video, timesMs)) {
			expect([width, height, luma.length]).toEqual([64, 48, 64 * 48]);
			seen.push(luma[24 * 64 + 32]);
		}
		return seen;
	};

	it("shows the last frame before each moment", async () => {
		const [black, dark, stillDark, light, end] = await middle(0, 1200, 4990, 5100, 9000);
		expect(black).toBeLessThan(30);
		expect(dark).toBeGreaterThan(black + 30);
		expect(stillDark).toBe(dark);
		expect(light).toBeGreaterThan(dark + 60);
		expect(end).toBe(light);
	});

	it("starts late, and gives moments that fall together the same picture", async () => {
		const [one, two, three] = await middle(4000, 4001, 5200);
		expect(two).toBe(one);
		expect(three).toBeGreaterThan(one + 60);
		// All of them after the end of the video.
		expect(await middle(20_000, 21_000)).toEqual([three, three]);
		expect(await middle()).toEqual([]);
	});

	it("shows one in color, small enough to send along", async () => {
		const file = path.join(dir, "shown.jpg");
		const shown = async (ms: number, width?: number) => {
			fs.writeFileSync(file, await readColorPicture(program, video, ms, width));
			const [picture] = await toArray(readPictures(program, file, [0]));
			return [
				picture.width,
				picture.height,
				picture.luma[(picture.width * picture.height) >> 1],
			];
		};
		const [width, height, dark] = await shown(1200, 32);
		expect([width, height]).toEqual([32, 24]);
		expect(dark).toBeGreaterThan(40);
		expect(dark).toBeLessThan(110);
		// It never gets larger than the video.
		const [full, , light] = await shown(9000);
		expect(full).toBe(64);
		expect(light).toBeGreaterThan(150);
	});

	it("says when there is nothing to read", async () => {
		const broken = path.join(dir, "broken.mp4");
		fs.writeFileSync(broken, "not a video");
		await expect(readPictures(program, broken, [0]).next()).rejects.toThrow(
			"Could not read a picture from the recording",
		);
		await expect(readPictures(path.join(dir, "missing"), video, [0]).next()).rejects.toThrow();
	});
});
