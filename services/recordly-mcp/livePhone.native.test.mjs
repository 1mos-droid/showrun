import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

// From the checkout with desktop dependencies installed:
// RECORDLY_NATIVE_DEMO_TEST=1 node --test services/recordly-mcp/livePhone.native.test.mjs
// On Linux without a screen, run it under xvfb-run. No site traffic or credentials.
test(
	"An agent uses the built-in phone step by step and records it",
	{ skip: process.env.RECORDLY_NATIVE_DEMO_TEST !== "1", timeout: 90000 },
	async (t) => {
		const require = createRequire(import.meta.url);
		const electron = require("electron"),
			ffmpeg = require("ffmpeg-static");
		assert.ok(electron && ffmpeg, "Install desktop dependencies including the FFmpeg binary");
		const { build } = await import("esbuild");
		const dir = await mkdtemp(join(tmpdir(), "showrun-live-phone-"));
		t.after(() => rm(dir, { recursive: true, force: true }));
		await mkdir(join(dir, "profile"));
		const outfile = join(dir, "main.cjs");
		await build({
			platform: "node",
			bundle: true,
			format: "cjs",
			external: ["electron"],
			banner: {
				js: "const __importMetaUrl=require('node:url').pathToFileURL(__filename).href;",
			},
			define: { "import.meta.url": "__importMetaUrl" },
			outfile,
			logLevel: "error",
			plugins: [
				{
					name: "fixture-ffmpeg",
					setup(ctx) {
						ctx.onLoad({ filter: /[/\\]ipc[/\\]ffmpeg[/\\]binary\.ts$/ }, () => ({
							contents: `export const getFfmpegBinaryPath=async()=>${JSON.stringify(ffmpeg)};export const getFfprobeBinaryPath=async()=>null;`,
						}));
					},
				},
			],
			stdin: {
				resolveDir: resolve(import.meta.dirname, "../.."),
				contents: `
 const { app, BrowserWindow, nativeImage } = require("electron");
 const { join } = require("node:path");
 const { writeFileSync } = require("node:fs");
 const { setTimeout: sleep } = require("node:timers/promises");
 const { createLivePhone } = require("./electron/phone/livePhone.ts");
 app.setPath("userData",join(__dirname,"profile"));
 app.dock?.hide();
 app.on("window-all-closed",()=>{});
 setTimeout(()=>app.exit(2),80000);
 const until=async(test)=>{for(let i=0;i<150&&!test();i++)await sleep(100)};
 app.whenReady().then(async()=>{
 const opened=[];
 const phone=createLivePhone({recordingsDir:async()=>__dirname,openTake:(video)=>opened.push(video)});
 await phone.open("recordly:demo","rounded-notch");
 const desktop=phone.desktop();
 const screen=await desktop.monitor();
 // Right after the page opened, as an agent looks at it.
 writeFileSync(join(__dirname,"shot.png"),await desktop.screenshot(screen));
 const shotColours=new Set();
 {const pixels=nativeImage.createFromPath(join(__dirname,"shot.png")).toBitmap();for(let i=0;i<pixels.length;i+=404)shotColours.add(pixels.readUInt32LE(i))}
 const { recording } = phone;
 const { steps } = recording;
 const page=BrowserWindow.getAllWindows()[0].webContents;
 const read=(code)=>page.executeJavaScript(code);
 const at=await read("(()=>{const r=document.querySelector('#search').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()");
 const chose=await recording.selectSource({kind:"screen",displayId:0});
 recording.requestStart();
 await until(()=>recording.isRecording());
 await sleep(600);
 await steps.record("click","Find a project",async(draft)=>{draft.at=at;await desktop.moveTo(at);await desktop.click("left",1)});
 await steps.record("type",undefined,async(draft)=>{draft.text="Garden";await desktop.typeText("Garden")});
 await sleep(400);
 const typed=await read("document.querySelector('#search').value");
 const scrollStart=await read("scrollY");
 await steps.record("scroll",undefined,async(draft)=>{Object.assign(draft,{dx:0,dy:5});await desktop.scroll(0,5)});
 await sleep(600);
 const scrolled=await read("scrollY");
 await desktop.pressKeys("ctrl+a");
 const refused=await phone.close().then(()=>"closed",(error)=>error.message);
 await steps.record("scroll",undefined,async(draft)=>{Object.assign(draft,{dx:0,dy:-5});await desktop.scroll(0,-5)});
 await sleep(400);
 // A drop-down list is in the picture, a finger chooses from it, and the video doesn't flash.
 const list=await read("(()=>{const r=document.querySelector('#sort').getBoundingClientRect();return {x:Math.round(r.x+60),y:Math.round(r.y+r.height/2),bottom:r.bottom}})()");
 const colour=async(at)=>{const image=(await desktop.screenshot(screen)),i=nativeImage.createFromBuffer(image),{width}=i.getSize();const o=4*(Math.round(at.y)*width+Math.round(at.x));return [...i.toBitmap().subarray(o,o+3)].join()};
 const row={x:list.x+200,y:list.bottom+14};
 const before=await colour(row);
 await desktop.moveTo(list);await desktop.click("left",1);
 const listShown=(await colour(row))!==before;
 await desktop.moveTo({x:list.x,y:list.bottom+42});await desktop.click("left",1);
 await sleep(400);
 const sorted=await read("document.querySelector('#sort').value+' '+document.querySelector('details').open");
 recording.requestStop();
 await until(()=>!recording.isRecording()&&opened.length>0);
 // The phone stays when another page doesn't open, and says so when it's gone by itself.
 const stayed=await phone.open("https://no-such-page.example.com/","rounded-notch").catch((error)=>error.message);
 const stillThere=phone.isOpen()&&phone.lost()===null;
 page.forcefullyCrashRenderer();
 await until(()=>!phone.isOpen());
 const lost=phone.lost();
 const closed=await phone.close();
 const found=phone.lost();
 writeFileSync(join(__dirname,"result.json"),JSON.stringify({chose,typed,scrollStart,scrolled,refused,closed,opened,listShown,sorted,stayed,stillThere,lost,found,colours:shotColours.size,windows:BrowserWindow.getAllWindows().length}));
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
			timeout: 85000,
		});
		const result = JSON.parse(await readFile(join(dir, "result.json"), "utf8"));
		t.diagnostic(JSON.stringify(result));
		assert.equal(result.chose, true);
		assert.equal(result.typed, "Garden");
		// Five wheel notches are five hundred points.
		assert.ok(
			Math.abs(result.scrolled - result.scrollStart - 500) <= 10,
			"The swipe didn't scroll as far as asked",
		);
		assert.equal(result.refused, "Stop the recording on the phone first.");
		assert.equal(result.listShown, true, "The open list isn't in the screenshot");
		// The tap chose from the list and didn't reach the page below it.
		assert.equal(result.sorted, "name false");
		assert.match(result.stayed, /could not open that page.*still shows recordly:demo/);
		assert.equal(result.stillThere, true);
		assert.match(result.lost, /crashed/);
		assert.equal(result.found, null);
		assert.equal(result.closed, true);
		assert.equal(result.windows, 0);
		assert.equal(result.opened.length, 1);
		assert.ok(result.colours > 5, "The first screenshot is empty");
		// The screenshot is in the page's points, which the agent's coordinates use.
		const shot = await readFile(join(dir, "shot.png"));
		assert.deepEqual([shot.readUInt32BE(16), shot.readUInt32BE(20)], [390, 844]);
		// The take is the phone's screen in its own pixels, with its pointer and steps.
		const [video] = result.opened;
		const probe = spawnSync(ffmpeg, ["-hide_banner", "-i", video], { encoding: "utf8" });
		assert.match(probe.stderr, /1170x2532/);
		const pointer = JSON.parse(await readFile(video + ".cursor.json", "utf8"));
		assert.ok(pointer.some(({ interactionType }) => interactionType === "click"));
		const { target, steps } = JSON.parse(await readFile(video + ".steps.json", "utf8"));
		assert.equal(target.kind, "web");
		assert.equal(target.device, "rounded-notch");
		// The editor opens it dressed for that phone.
		const session = JSON.parse(
			await readFile(video.replace(/\.mp4$/, ".recordly-session.json"), "utf8"),
		);
		assert.equal(session.phoneDevice, "rounded-notch");
		assert.deepEqual(
			steps.map(({ action }) => action),
			["click", "type", "scroll", "scroll"],
		);
		// In the page's points, as Shoot again plays them.
		assert.deepEqual([steps[2].dy, steps[3].dy], [500, -500]);
		const light = spawnSync(
			ffmpeg,
			[
				...["-loglevel", "error", "-i", video, "-vf"],
				"scale=60:130,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
				...["-f", "null", "-"],
			],
			{ encoding: "utf8" },
		);
		const frames = [...light.stdout.matchAll(/YAVG=([\d.]+)/g)].map(([, y]) => Number(y));
		assert.ok(frames.length > 60);
		assert.ok(Math.max(...frames) < 234, "The video flashes white when the list opens");
		assert.ok(steps[0].pressMs !== undefined, "The tap has no press time");
		assert.ok(steps[0].at.cx > 0.4 && steps[0].at.cx < 0.6);
	},
);
