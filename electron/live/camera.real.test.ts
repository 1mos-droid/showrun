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
		window.watch = async (name) => {
			const any = await navigator.mediaDevices.getUserMedia({ video: true });
			const cameras = (await navigator.mediaDevices.enumerateDevices()).filter(
				({ kind }) => kind === "videoinput",
			);
			for (const track of any.getTracks()) track.stop();
			const mine = cameras.find(({ label }) => label.includes(name));
			const names = cameras.map(({ label }) => label);
			if (!mine) return names;
			const video = document.querySelector("video")!;
			video.srcObject = await navigator.mediaDevices.getUserMedia({
				video: { deviceId: { exact: mine.deviceId }, width: 1280, height: 720 },
			});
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

const last = (page: Page) => page.evaluate(() => window.looks.at(-1));
const isRed = (look?: Look) => Boolean(look && look.red > 200 && look.blue < 60);
const isBlue = (look?: Look) => Boolean(look && look.blue > 200 && look.red < 60);

describe.runIf(mode)("a camera of this computer", () => {
	let browser: Browser;
	beforeAll(async () => {
		browser = await chromium.launch({
			...(mode === "page" ? {} : { channel: "chrome" }),
			args: [
				"--use-fake-ui-for-media-stream",
				...(mode === "page" ? ["--use-fake-device-for-media-stream"] : []),
			],
		});
	}, 60_000);
	afterAll(() => browser?.close());

	it.runIf(mode === "page")("shows a call the test picture", async () => {
		const page = await openCall(browser);
		say("cameras:", await page.evaluate(() => window.watch("fake")));
		await vi.waitFor(async () => expect((await last(page))?.width).toBe(1280), 10_000);
	});

	it.runIf(mode === "1")("shows what Showrun shows", { timeout: 120_000 }, async () => {
		const told: (LiveCamera | null)[] = [];
		const problems: string[] = [];
		const camera = followCamera({
			tell: (now) => told.push(now),
			needsSetup: () => problems.push("There is no camera."),
			failed: (problem, device) => problems.push(`${device.name}: ${problem}`),
		});
		const device = await findCamera(CALL);
		say("found:", JSON.stringify(device));
		expect(device).toMatchObject({ name: "Showrun Camera", isBusy: false });
		const about = async (what: string) =>
			(
				await fs
					.readFile(`/sys/class/video4linux/${device?.path.slice(5)}/${what}`, "utf8")
					.catch(String)
			).trim();

		await camera.want(CALL);
		camera.show(plain(RED, CALL));
		await vi.waitFor(async () => expect(await about("format")).toContain("1280x720"), 5000);
		say("fed:", await about("format"), await about("state"), "|", problems);
		expect(await findCamera(CALL)).toMatchObject({ isBusy: true });

		const page = await openCall(browser);
		say("cameras in Chrome:", await page.evaluate(() => window.watch("Showrun Camera")));
		await vi.waitFor(async () => expect(isRed(await last(page))).toBe(true), 10_000);
		say("Chrome sees:", JSON.stringify(await last(page)));
		expect((await last(page))?.width).toBe(1280);

		// How late a call shows something, with pictures coming all the time.
		const [red, blue] = [plain(RED, CALL), plain(BLUE, CALL)];
		const delays: number[] = [];
		for (let turn = 0; turn < 10; turn++) {
			for (let count = 0; count < 15; count++) {
				camera.show(red);
				await wait(33);
			}
			const atMs = Date.now();
			for (let count = 0; count < 15; count++) {
				camera.show(blue);
				await wait(33);
			}
			const looks = await page.evaluate(
				(from) => window.looks.filter((look) => look.atMs >= from),
				atMs,
			);
			delays.push((looks.find(isBlue)?.atMs ?? Number.NaN) - atMs);
		}
		say("delay in ms:", delays.join(" "));

		// Someone who comes later, while nothing moves.
		const late = await openCall(browser);
		await late.evaluate(() => window.watch("Showrun Camera"));
		await vi.waitFor(async () => expect(isBlue(await last(late))).toBe(true), 10_000);
		await late.close();
		say("a late one sees it too |", problems);

		// The call stays open while Showrun stops and starts again.
		await camera.want(null);
		await vi
			.waitFor(
				async () => expect(await findCamera(CALL)).toMatchObject({ isBusy: false }),
				5000,
			)
			.catch(() => say("still seems busy after the end"));
		say("after the end:", await about("format"), await about("state"));
		await wait(1500);
		await camera.want(CALL);
		camera.show(red);
		const goesOn = await vi
			.waitFor(async () => expect(isRed(await last(page))).toBe(true), 8000)
			.then(
				() => true,
				() => false,
			);
		say("an open call goes on by itself:", goesOn, "|", problems);

		// Another size while the call is open, as with the switch for OBS.
		await camera.want(OBS);
		camera.show(plain(BLUE, OBS));
		await wait(3000);
		say(
			"larger during a call:",
			await about("format"),
			JSON.stringify(await last(page)),
			"|",
			problems,
		);
		await page.close();
		await camera.want(null);
		await wait(500);
		problems.length = 0;

		// And with nobody watching.
		await camera.want(OBS);
		camera.show(plain(BLUE, OBS));
		await vi.waitFor(async () => expect(await about("format")).toContain("1920x1080"), 5000);
		const reader = spawn(ffmpeg, [
			"-loglevel",
			"info",
			"-f",
			"v4l2",
			"-i",
			device!.path,
			"-frames:v",
			"5",
			"-f",
			"null",
			"-",
		]);
		let words = "";
		reader.stderr.on("data", (chunk) => {
			words += chunk;
		});
		await Promise.race([new Promise((resolve) => reader.once("close", resolve)), wait(8000)]);
		reader.kill();
		say(
			"OBS's size:",
			words.match(/Stream #0:0: Video: rawvideo[^\n]*/)?.[0] ?? words.slice(-600),
		);

		// A second program that feeds the same camera.
		const other: string[] = [];
		const second = followCamera({
			tell: () => undefined,
			needsSetup: () => other.push("none"),
			failed: (problem, { isBusy }) => other.push(`${isBusy}: ${problem}`),
		});
		await second.want(OBS);
		second.show(plain(RED, OBS));
		await wait(2000);
		say("a second one is told:", other.join(" | ") || "nothing");
		await second.want(null);
		await camera.want(null);
		await wait(300);
		expect(problems).toEqual([]);
	});
});
