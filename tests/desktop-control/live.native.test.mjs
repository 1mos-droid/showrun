import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { bundle, electronProgram, root, startTaskbook, stopProgram } from "./harness.mjs";
import { startShowrun, until, wait } from "./showrun.mjs";

// Live mode in the built app and on the real desktop: Taskbook is shown, someone
// points, clicks and holds the picture, and the take opens in the editor.
//
// npx vite build && npm run normalize:electron-main-cjs
// SHOWRUN_DESKTOP_CONTROL_TEST=1 node --test tests/desktop-control/live.native.test.mjs
// On Linux, give it a screen of its own: tests/desktop-control/on-hidden-screen.sh
// SHOWRUN_DESKTOP_CONTROL_OUT keeps the pictures, the take and the log.

const ffmpeg = createRequire(import.meta.url)("ffmpeg-static");
const command = process.platform === "darwin" ? "cmd" : "ctrl";
/** Pictures are compared in this size. */
const [WIDE, HIGH] = [480, 270];

/** Something that moves the real pointer. */
async function startHand(work) {
	const address = path.join(work, "hand.txt");
	const program = electronProgram(
		await bundle("hand.ts", path.join(work, "hand.cjs")),
		{ HAND: JSON.stringify({ address, root }) },
		path.join(work, "hand-profile"),
	);
	const child = spawn(program.command, program.args, { env: program.env, stdio: "inherit" });
	// On macOS, its helpers are built the first time.
	const port = await until(
		"The hand",
		() => existsSync(address) && readFileSync(address, "utf8"),
		150_000,
	);
	const act =
		(name) =>
		async (...args) => {
			const answer = await fetch(`http://127.0.0.1:${port}`, {
				method: "POST",
				body: JSON.stringify({ do: name, with: args }),
			});
			const text = await answer.text();
			if (!answer.ok) throw new Error(`${name}: ${text}`);
			return JSON.parse(text);
		};
	return {
		moveTo: act("moveTo"),
		click: () => act("click")("left", 1),
		pressKeys: act("pressKeys"),
		windows: act("windows"),
		focusWindow: act("focusWindow"),
		stop: () => stopProgram(child),
	};
}

/** How many of the pixels differ clearly, and where the first and last ones are. */
function difference(one, other) {
	let count = 0;
	const box = [WIDE, HIGH, 0, 0];
	for (let at = 0; at < one.length; at++) {
		if (Math.abs(one[at] - other[at]) < 40) continue;
		count++;
		const [x, y] = [at % WIDE, Math.floor(at / WIDE)];
		box[0] = Math.min(box[0], x);
		box[1] = Math.min(box[1], y);
		box[2] = Math.max(box[2], x);
		box[3] = Math.max(box[3], y);
	}
	return { count, where: count > 0 ? box.join(" ") : "nowhere" };
}

/** One picture of a video or a file, in grey and in the size that is compared. */
function readPicture(file, atSeconds = 0) {
	const { stdout, stderr } = spawnSync(
		ffmpeg,
		[
			...["-loglevel", "error", "-i", file, "-ss", String(atSeconds), "-frames:v", "1"],
			...["-vf", `scale=${WIDE}:${HIGH}`, "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"],
		],
		{ maxBuffer: 1e8 },
	);
	assert.equal(stdout.length, WIDE * HIGH, `${path.basename(file)}: ${stderr}`);
	return stdout;
}

test(
	"live mode shows a real app",
	{ skip: process.env.SHOWRUN_DESKTOP_CONTROL_TEST !== "1", timeout: 400_000 },
	async (t) => {
		const kept = process.env.SHOWRUN_DESKTOP_CONTROL_OUT;
		const work = await mkdtemp(path.join(tmpdir(), "showrun-live-"));
		const out = path.join(kept ? path.resolve(kept) : work, "live");
		await mkdir(out, { recursive: true });
		const stops = [];
		t.after(async () => {
			for (const stop of stops) stop();
			await wait(1000);
			await rm(work, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
		});

		const results = [];
		/** Every check runs, whatever happened before it, so that one run tells everything. */
		async function check(name, act) {
			const result = await act().then(
				(detail) => ({ name, ok: true, detail: detail ?? "" }),
				(error) => ({ name, ok: false, detail: String(error?.message ?? error) }),
			);
			results.push(result);
			console.log(`${result.ok ? "ok  " : "FAIL"} ${name}: ${result.detail}`);
			await writeFile(path.join(out, "report.json"), JSON.stringify(results, null, "\t"));
			if (!result.ok) await photographScreen(`failed-${results.length}`);
		}

		const taskbook = await startTaskbook(work);
		stops.push(taskbook.stop);
		const hand = await startHand(work);
		stops.push(hand.stop);
		const showrun = await startShowrun(work);
		stops.push(showrun.stop);
		const bar = await showrun.window("windowType=hud-overlay");
		await wait(1500);
		const order = (wish) => bar.evaluate((it) => window.electronAPI.live.order(it), wish);
		const status = () => order({ do: "status" });

		/** Everything on the screen, to understand what went wrong. */
		async function photographScreen(name) {
			const png = await showrun.app
				.evaluate(async ({ desktopCapturer }) => {
					const [screen] = await desktopCapturer.getSources({
						types: ["screen"],
						thumbnailSize: { width: 1280, height: 800 },
					});
					return screen?.thumbnail.toPNG().toString("base64");
				})
				.catch(() => undefined);
			if (png) await writeFile(path.join(out, `${name}.png`), Buffer.from(png, "base64"));
		}

		/** What people see now, as a file, and in grey to compare it. */
		async function look(name) {
			const png = await showrun.app.evaluate(async ({ BrowserWindow }) => {
				const its = BrowserWindow.getAllWindows().find(
					(window) => window.getTitle() === "Showrun Live",
				);
				return (await its?.webContents.capturePage())?.toPNG().toString("base64");
			});
			assert.ok(png, "The Live window is open");
			const file = path.join(out, `${name}.png`);
			await writeFile(file, Buffer.from(png, "base64"));
			return readPicture(file);
		}

		// The empty part below the list at the left. Nothing there answers the pointer.
		const { bounds } = readFileSync(taskbook.log, "utf8")
			.trim()
			.split("\n")
			.map(JSON.parse)
			.findLast(({ type }) => type === "layout");
		const low = { x: bounds.x + 90, y: bounds.y + bounds.height - 40 };
		const high = { x: bounds.x + 90, y: bounds.y + bounds.height - 220 };
		async function focusTaskbook() {
			const windows = await hand.windows();
			const its = windows.find(({ title }) => title.includes("Taskbook"));
			assert.ok(its, `Taskbook is in the list: ${windows.map((it) => it.title).join(" | ")}`);
			await hand.focusWindow(its.address);
			await wait(800);
		}

		let live;
		await check("goes live with a window", async () => {
			await focusTaskbook();
			await order({ do: "start" });
			if (process.platform === "linux") {
				const picker = await showrun.window("windowType=source-selector");
				await picker
					.getByText(/Taskbook/)
					.first()
					.click({ timeout: 40_000 });
			} else {
				// There one points at the window itself, through a glass pane over the screen.
				const pane = await showrun.window("windowType=capture-picker");
				// It knows what is under the pointer before it is on the screen.
				await until("The pane", () =>
					showrun.app.evaluate(({ BrowserWindow }) =>
						BrowserWindow.getAllWindows().some(
							(window) =>
								window.isVisible() &&
								window.webContents.getURL().includes("capture-picker"),
						),
					),
				);
				await wait(1000);
				await until("The name of the window", async () => {
					await hand.moveTo(high);
					await wait(100);
					await hand.moveTo(low);
					return pane.getByText(/Taskbook/).count();
				});
				await photographScreen("0-picker");
				await hand.click();
			}
			live = await showrun.window("windowType=live");
			live.on("console", (message) => {
				if (/error|warning/.test(message.type())) console.log("live:", message.text());
			});
			await bar.getByRole("button", { name: "Go on air" }).waitFor({ timeout: 120_000 });
			await wait(1500);
			const { notifications, keys } = await status();
			return JSON.stringify({ notifications, keys });
		});

		let onAirAtMs = 0;
		const sinceOnAir = () => (Date.now() - onAirAtMs) / 1000;
		const moments = {};
		const seen = {};

		await check("goes on air", async () => {
			await bar.getByRole("button", { name: "Go on air" }).click();
			onAirAtMs = Date.now();
			assert.equal((await status()).phase, "onAir");
			await focusTaskbook();
			// Someone looks around first. Showrun may have to find out whether the pointer
			// is in the picture, and draws one if it isn't.
			for (const place of [high, low, high, low, high]) {
				await hand.moveTo(place);
				await wait(1200);
			}
		});
		await check("follows the pointer", async () => {
			await hand.moveTo(low);
			await wait(900);
			seen.low = await look("1-pointer-low");
			moments.low = sinceOnAir();
			await wait(300);
			await hand.moveTo(high);
			await wait(900);
			seen.high = await look("2-pointer-high");
			moments.high = sinceOnAir();
			await wait(300);
			const { count, where } = difference(seen.low, seen.high);
			assert.ok(count > 5, `Nothing moved (${count} pixels)`);
			assert.ok(count < 3000, `More than the pointer moved: ${count} pixels at ${where}`);
			return `${count} pixels at ${where}`;
		});
		await check("zooms in on a click, and out again", async () => {
			await hand.click();
			const clickedAtMs = Date.now();
			// It zooms out by itself soon, so nothing slow may come between.
			await wait(1200);
			const near = await look("3-zoomed-in");
			const { count } = difference(seen.high, near);
			const tookMs = Date.now() - clickedAtMs;
			assert.ok(count > 3000, `Only ${count} pixels changed, seen within ${tookMs} ms`);
			await wait(3200);
			const { count: left } = difference(seen.high, await look("4-zoomed-out"));
			assert.ok(left < 500, `${left} pixels are still different afterwards`);
			return `${count} pixels changed, and ${left} are left`;
		});
		await check("holds the picture with its key", async () => {
			await hand.pressKeys(`${command}+alt+p`);
			await until("The hold", async () => (await status()).isHeld, 3000);
			const before = await look("5-held");
			await hand.moveTo(low);
			await wait(700);
			const { count } = difference(before, await look("6-held-still"));
			await hand.pressKeys(`${command}+alt+p`);
			await until("The end of the hold", async () => !(await status()).isHeld, 3000);
			assert.equal(count, 0, "The picture stands still");
		});
		await check("zooms with its key", async () => {
			await wait(900);
			const before = await look("7-before-the-key");
			await hand.pressKeys(`${command}+alt+z`);
			await wait(1400);
			const { count } = difference(before, await look("8-after-the-key"));
			assert.ok(count > 3000, `Only ${count} pixels changed`);
			return `${count} pixels changed`;
		});
		await check("goes on behind another window", async () => {
			const covered = showrun.app.evaluate(async ({ BrowserWindow }) => {
				const its = BrowserWindow.getAllWindows().find(
					(window) => window.getTitle() === "Showrun Live",
				);
				const cover = new BrowserWindow({
					...its.getBounds(),
					frame: false,
					alwaysOnTop: true,
					focusable: false,
					backgroundColor: "#335577",
				});
				await cover.loadURL("data:text/html,<title>Cover</title>");
				await new Promise((resolve) => setTimeout(resolve, 4000));
				cover.destroy();
			});
			await wait(1500);
			const drawn = await live.evaluate(
				() =>
					new Promise((resolve) => {
						let count = 0;
						const step = () => {
							count++;
							requestAnimationFrame(step);
						};
						requestAnimationFrame(step);
						setTimeout(() => resolve(count / 2), 2000);
					}),
			);
			await covered;
			assert.ok(drawn >= 10, `Only ${drawn} drawings a second`);
			return `${drawn} drawings a second`;
		});

		let take;
		await check("saves the take and opens it in the editor", async () => {
			const lasted = sinceOnAir();
			await bar.getByRole("button", { name: "Stop live mode" }).click();
			const editor = await showrun.window("windowType=editor");
			await editor
				.locator('[data-timeline-item][data-variant="clip"]')
				.first()
				.waitFor({ timeout: 60_000 });
			const files = (await readdir(showrun.profile, { recursive: true })).map((file) =>
				path.join(showrun.profile, file),
			);
			take = files.find((file) => /recording-\d+\.(webm|mp4)$/.test(file));
			assert.ok(take, `There is a take among ${files.filter((f) => /recording/.test(f))}`);
			for (const file of files.filter((name) => name.startsWith(take)))
				await cp(file, path.join(out, path.basename(file)));
			const { samples = [] } = JSON.parse(
				await readFile(`${take}.cursor.json`, "utf8").catch(() => "{}"),
			);
			const presses = samples.filter(({ interactionType }) =>
				/^(click|double-click)$/.test(interactionType),
			);
			await editor.screenshot({ path: path.join(out, "9-editor.png") });
			const zooms = await editor.locator('[data-timeline-item][data-variant="zoom"]').count();
			const seconds = await editor.evaluate(() => document.querySelector("video")?.duration);
			assert.ok(samples.length > 50, `Only ${samples.length} places of the pointer`);
			assert.ok(presses.length > 0, "The click is in the take");
			assert.ok(seconds > lasted - 4, `${seconds} of ${lasted} seconds were saved`);
			return `${seconds} of ${lasted.toFixed(1)} s, ${samples.length} places, ${presses.length} clicks, ${zooms} zooms`;
		});
		await check("shows only one pointer", async () => {
			assert.ok(take, "There is a take");
			const { count, where } = difference(
				readPicture(take, moments.low),
				readPicture(take, moments.high),
			);
			// Either the system's own is in the picture, or the editor draws one over it.
			const isTaken = count > 5;
			const { hideOverlayCursorByDefault: hidesDrawn = false } = JSON.parse(
				await readFile(take.replace(/\.\w+$/, ".recordly-session.json"), "utf8"),
			);
			assert.equal(isTaken, hidesDrawn, `${count} pixels moved at ${where}`);
			return isTaken ? "the system's own" : "Showrun's";
		});
		await writeFile(path.join(out, "showrun.log"), showrun.log());

		for (const { name, ok, detail } of results)
			await t.test(name, (t) => {
				if (detail) t.diagnostic(detail);
				assert.ok(ok, detail);
			});
	},
);
