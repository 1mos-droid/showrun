import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

// From the checkout with desktop dependencies installed:
// RECORDLY_NATIVE_DEMO_TEST=1 node --test services/recordly-mcp/phoneDemo.native.test.mjs
// On Linux without a screen, run it under xvfb-run. No site traffic or credentials.
test(
	"Electron records the offline sample on a phone, sharp and by touch",
	{ skip: process.env.RECORDLY_NATIVE_DEMO_TEST !== "1", timeout: 60000 },
	async (t) => {
		const require = createRequire(import.meta.url);
		const electron = require("electron"),
			ffmpeg = require("ffmpeg-static");
		assert.ok(electron && ffmpeg, "Install desktop dependencies including the FFmpeg binary");
		const { build } = await import("esbuild");
		const dir = await mkdtemp(join(tmpdir(), "showrun-phone-smoke-"));
		t.after(() => rm(dir, { recursive: true, force: true }));
		await mkdir(join(dir, "profile"));
		const outfile = join(dir, "main.cjs");
		await build({
			platform: "node",
			bundle: true,
			format: "cjs",
			external: ["electron"],
			outfile,
			plugins: [
				{
					name: "fixture-ffmpeg",
					setup(ctx) {
						ctx.onLoad({ filter: /[/\\]ipc[/\\]ffmpeg[/\\]binary\.ts$/ }, () => ({
							contents: `export const getFfmpegBinaryPath=async()=>${JSON.stringify(ffmpeg)};`,
						}));
					},
				},
			],
			stdin: {
				resolveDir: resolve(import.meta.dirname, "../.."),
				contents: `
 const { app } = require("electron");
 const { join } = require("node:path");
 const { writeFileSync } = require("node:fs");
 const { recordDemo } = require("./electron/agentDemo.ts");
 app.setPath("userData",join(__dirname,"profile"));
 app.dock?.hide();
 app.on("window-all-closed",()=>{});
 setTimeout(()=>app.exit(2),50000);
 app.whenReady().then(async()=>{
 const output=await recordDemo({url:"recordly:demo",device:"rounded-notch",steps:[
 {action:"click",target:{label:"Find a project"}},
 {action:"type",text:"Garden"},
 {action:"click",target:{label:"Display options"}},
 {action:"scroll",deltaY:500}
 ]},__dirname,new AbortController().signal);
 writeFileSync(join(__dirname,"result.json"),JSON.stringify({output}));
 app.exit(0);
 }).catch(error=>{console.error(error);app.exit(1)});
 `,
			},
		});
		const env = { ...process.env };
		delete env.ELECTRON_RUN_AS_NODE;
		delete env.NODE_OPTIONS;
		const root = process.getuid?.() === 0 ? ["--no-sandbox"] : [];
		execFileSync(electron, [...root, "--user-data-dir=" + join(dir, "profile"), outfile], {
			env,
			stdio: "pipe",
			timeout: 55000,
		});
		const { output } = JSON.parse(await readFile(join(dir, "result.json"), "utf8"));
		assert.equal(output.error, undefined);
		const path = join(dir, output.file);
		// The video is the phone's screen in its own pixels: 390 × 844 points at 3.
		const probe = spawnSync(ffmpeg, ["-hide_banner", "-i", path], { encoding: "utf8" });
		assert.match(probe.stderr, /1170x2532/);
		const { target, steps } = JSON.parse(await readFile(path + ".steps.json", "utf8"));
		assert.equal(target.device, "rounded-notch");
		assert.deepEqual(target.size, { width: 390, height: 844 });
		assert.deepEqual(
			steps.map(({ action }) => action),
			["click", "type", "click", "scroll"],
		);
		// The swipe moved the page: the picture after it differs from the one before.
		const scroll = output.actions.at(-1);
		const still = (ms) =>
			execFileSync(ffmpeg, [
				"-loglevel",
				"error",
				"-ss",
				String(ms / 1000),
				"-i",
				path,
				"-frames:v",
				"1",
				"-vf",
				"scale=78:169",
				"-pix_fmt",
				"gray",
				"-f",
				"rawvideo",
				"pipe:1",
			]);
		const before = still(scroll.startMs - 100),
			after = still(scroll.endMs + 400);
		const changed = after.filter((v, i) => Math.abs(v - before[i]) > 12).length;
		t.diagnostic(`Pixels changed by the swipe: ${changed} of ${after.length}`);
		assert.ok(changed > after.length / 10, "The swipe didn't move the page");
	},
);
