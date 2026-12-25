import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import { type Browser, chromium, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { LiveCamera } from "../../src/shared/live";

// With the real module and the real Chrome. Run it where /dev/video* may be fed:
// SHOWRUN_CAMERA_TEST=1 npx vitest --run electron/live/camera.real.test.ts
// With SHOWRUN_CAMERA_TEST=page it only tries the page, with Chrome's own test picture.

const ffmpeg = createRequire(import.meta.url)("ffmpeg-static") as string;
vi.mock("../ipc/ffmpeg/binary", () => ({ getFfmpegBinaryPath: async () => ffmpeg }));

const { followCamera } = await import("./camera");
const { findCamera } = await import("./cameraDevice");

const mode = process.env.SHOWRUN_CAMERA_TEST;
const say = (...words: unknown[]) => process.stdout.write(`[camera] ${words.join(" ")}\n`);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const CALL = { width: 1280, height: 720, isForCalls: true };
const OBS = { width: 1920, height: 1080, isForCalls: false };
const RED = [255, 0, 0];
const BLUE = [0, 0, 255];

function plain([red, green, blue]: number[], { width, height }: { width: number; height: number }) {
	const picture = new Uint8Array(width * height * 4);
	for (let at = 0; at < picture.length; at += 4) picture.set([red, green, blue, 255], at);
	return picture;
}

type Look = { red: number; blue: number; width: number; atMs: number };
declare global {
	interface Window {
		watch(name: string): Promise<string[]>;
		looks: Look[];
		/** What happened to the camera, as the call sees it. */
		news: string[];
	}
}

/** What a call does: it takes a camera by its name and shows it. */
async function openCall(browser: Browser): Promise<Page> {
	const page = await browser.newPage();
	// Only a secure page gets a camera.
	await page.route("https://call.test/**", (route) =>
		route.fulfill({ contentType: "text/html", body: "<video autoplay muted></video>" }),
	);
	await page.goto("https://call.test/");
	await page.evaluate(() => {
		window.looks = [];
		window.news = [];
		window.watch = async (name) => {
			const video = document.querySelector("video")!;
			const any = await navigator.mediaDevices.getUserMedia({ video: true });
			const cameras = (await navigator.mediaDevices.enumerateDevices()).filter(
				({ kind }) => kind === "videoinput",
			);
			for (const track of any.getTracks()) track.stop();
			for (const track of (video.srcObject as MediaStream | null)?.getTracks() ?? [])
				track.stop();
			const mine = cameras.find(({ label }) => label.includes(name));
			const names = cameras.map(({ label }) => label);
			if (!mine) return names;
			const stream = await navigator.mediaDevices.getUserMedia({
				video: { deviceId: { exact: mine.deviceId }, width: 1280, height: 720 },
			});
			video.srcObject = stream;
			const beganAt = Date.now();
			for (const type of ["mute", "unmute", "ended"])
				stream
					.getVideoTracks()[0]
					.addEventListener(type, () =>
						window.news.push(`${type} after ${Date.now() - beganAt} ms`),
					);
			const paint = document.createElement("canvas").getContext("2d", {
				willReadFrequently: true,
			})!;
			const look = () => {
				paint.drawImage(video, 0, 0, 8, 8);
				const [red, , blue] = paint.getImageData(4, 4, 1, 1).data;
				window.looks.push({ red, blue, width: video.videoWidth, atMs: Date.now() });
				video.requestVideoFrameCallback(look);
			};
			video.requestVideoFrameCallback(look);
			return names;
		};
	});
	return page;
}

const last = async (page?: Page) => page?.evaluate(() => window.looks.at(-1));
const isRed = (look?: Look) => Boolean(look && look.red > 200 && look.blue < 60);
const isBlue = (look?: Look) => Boolean(look && look.blue > 200 && look.red < 60);

const isBlack = (look?: Look) => Boolean(look && look.red < 40 && look.blue < 40);

/** Slow computers, such as an emulated one, need more time for everything. */
const SLOWER = Number(process.env.SHOWRUN_CAMERA_SLOWER ?? 1);
const soon = (check: () => Promise<void>, ms: number) =>
	vi.waitFor(check, { timeout: ms * SLOWER, interval: 50 });

describe.runIf(mode)("a camera of this computer", () => {
	let browser: Browser;
	beforeAll(async () => {
		const args = [
			"--use-fake-ui-for-media-stream",
			...(mode === "page" ? ["--use-fake-device-for-media-stream"] : []),
		];
		const timeout = 30_000 * SLOWER;
		browser = await chromium
			.launch({ channel: "chrome", args, timeout })
			.catch(() => chromium.launch({ args, timeout }));
		say("browser:", browser.version());
	}, 70_000 * SLOWER);
	afterAll(() => browser?.close());

	it.runIf(mode === "page")("shows a call the test picture", async () => {
		const page = await openCall(browser);
		say("cameras:", await page.evaluate(() => window.watch("fake")));
		await soon(async () => expect((await last(page))?.width).toBe(1280), 10_000);
	});

	it.runIf(mode === "1")("shows what Showrun shows", { timeout: 200_000 * SLOWER }, async () => {
		const told: (LiveCamera | null)[] = [];
		const problems: string[] = [];
		const failures: string[] = [];
		/** Goes on with the next one after a failure, so that one run tells everything. */
		async function step(name: string, act: () => Promise<unknown>) {
			problems.length = 0;
			const result = await act().then(
				(answer) => answer ?? "ok",
				async (error) => {
					failures.push(name);
					return `FAILED: ${String(error?.message ?? error).split("\n")[0]} | ${await state()}`;
				},
			);
			say(
				`${name}:`,
				result,
				...(problems.length > 0 ? ["| told:", problems.join(" / ")] : []),
			);
		}
		const camera = followCamera({
			tell: (now) => told.push(now),
			needsSetup: () => problems.push("There is no camera."),
			failed: (problem, device) => problems.push(`${device.name}: ${problem}`),
		});
		const device = await findCamera(CALL);
		const about = async (what: string) =>
			(
				await fs
					.readFile(`/sys/class/video4linux/${device?.path.slice(5)}/${what}`, "utf8")
					.catch((error) => `(${error.code})`)
			).trim();
		const state = async () =>
			`${(await about("format")) || "no format"}, ${await about("state")}`;
		const isFed = (size: string) =>
			soon(
				// Older modules don't have a state.
				async () => expect(await state()).toMatch(new RegExp(`${size}.*(capture|ENOENT)`)),
				5000,
			);
		const [red, blue] = [plain(RED, CALL), plain(BLUE, CALL)];
		let page: Page | undefined;

		await step("found", async () => {
			expect(device).toMatchObject({ name: "Showrun Camera", isBusy: false });
			return `${JSON.stringify(device)} ${await state()}`;
		});
		await step("fed", async () => {
			await camera.want(CALL);
			camera.show(red);
			await isFed("1280x720");
			expect(await findCamera(CALL)).toMatchObject({ isBusy: true });
			return state();
		});
		await step("seen in a call", async () => {
			page = await openCall(browser);
			const names = await page.evaluate(() => window.watch("Showrun Camera"));
			expect(names.join()).toContain("Showrun Camera");
			await soon(async () => expect(isRed(await last(page))).toBe(true), 10_000);
			expect((await last(page))?.width).toBe(1280);
			return `${names} ${JSON.stringify(await last(page))}`;
		});
		/** How late a call shows something, ten times. */
		async function delays(show: (picture: Uint8Array) => Promise<void>) {
			const all: number[] = [];
			for (let turn = 0; turn < 10; turn++) {
				await show(red);
				const atMs = Date.now();
				await show(blue);
				const looks = await page?.evaluate(
					(from) => window.looks.filter((look) => look.atMs >= from),
					atMs,
				);
				all.push((looks?.find(isBlue)?.atMs ?? Number.NaN) - atMs);
			}
			// A slow computer may miss a colour. It says nothing about the delay anyway.
			if (SLOWER === 1) expect(Math.min(...all)).toBeGreaterThan(0);
			return all.join(" ");
		}
		await step("delay in ms, while pictures come all the time", () =>
			delays(async (picture) => {
				for (let index = 0; index < 15 * SLOWER; index++) {
					camera.show(picture);
					await wait(33);
				}
			}),
		);
		await step("delay in ms, with a single picture", () =>
			delays(async (picture) => {
				camera.show(picture);
				await wait(500 * SLOWER);
			}),
		);
		await step("someone who joins later, while nothing moves", async () => {
			const late = await openCall(browser);
			await late.evaluate(() => window.watch("Showrun Camera"));
			await soon(async () => expect(isBlue(await last(late))).toBe(true), 10_000);
			await late.close();
		});
		await step("black after the end, with the call still open", async () => {
			await camera.want(null);
			await soon(async () => expect(isBlack(await last(page))).toBe(true), 5000);
			return state();
		});
		await step("live again in the same call", async () => {
			await wait(5000);
			await camera.want(CALL);
			camera.show(red);
			await soon(async () => expect(isRed(await last(page))).toBe(true), 8000);
			return state();
		});
		await step("OBS's size while the call is open", async () => {
			await camera.want(OBS);
			expect(told.at(-1)).toMatchObject({ width: CALL.width });
			camera.show(blue);
			await soon(async () => expect(isBlue(await last(page))).toBe(true), 5000);
			return `${await state()} ${JSON.stringify(await last(page))}`;
		});
		await step("free again after the call", async () => {
			await camera.want(null);
			await page?.close();
			await soon(
				async () => expect(await findCamera(CALL)).toMatchObject({ isBusy: false }),
				10_000,
			);
			return state();
		});
		await step("OBS's size with nobody else", async () => {
			await camera.want(OBS);
			camera.show(plain(BLUE, OBS));
			await isFed("1920x1080");
			const reader = spawn(ffmpeg, [
				...["-loglevel", "info", "-f", "v4l2", "-i", device?.path ?? ""],
				...["-frames:v", "5", "-f", "null", "-"],
			]);
			let words = "";
			reader.stderr.on("data", (chunk) => {
				words += chunk;
			});
			const isDone = await Promise.race([
				new Promise((resolve) => reader.once("close", resolve)),
				wait(8000 * SLOWER).then(() => null),
			]);
			reader.kill();
			const stream = words.match(/Stream #0:0: Video: rawvideo[^\n]*/)?.[0];
			if (isDone !== 0 || !stream) throw new Error(words.slice(-300).replaceAll("\n", " / "));
			return stream;
		});
		await step("a second program that feeds it", async () => {
			const other: string[] = [];
			const second = followCamera({
				tell: () => undefined,
				needsSetup: () => other.push("none"),
				failed: (problem, { isBusy }) => other.push(`busy ${isBusy}: ${problem}`),
			});
			await second.want(OBS);
			second.show(plain(RED, OBS));
			await soon(async () => expect(other).toHaveLength(1), 5000).finally(() =>
				second.want(null),
			);
			return other[0];
		});
		await camera.want(null);
		expect(failures).toEqual([]);
	});
});
