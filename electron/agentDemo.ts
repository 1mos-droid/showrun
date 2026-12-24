import { randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BrowserWindow, type Session, session, type WebContents } from "electron";
import { agentStepsPath, type PlannedStep } from "../src/shared/agentSteps";
import { writeStepsFile } from "./agent/steps/stepsFile";
import { startDemoEncoder } from "./agentDemoEncoder";
import { BLANK_PAGE, restrictDemo } from "./agentDemoNetwork";
import { type Found, findLabel } from "./agentDemoPage";
import {
	type BrowserDriver,
	DemoError,
	desktop,
	type Label,
	play,
	type Script,
	sayTarget,
	type Viewport,
	validate,
} from "./agentDemoScript";
import { stepsOfDemo } from "./agentDemoSteps";
import { getFfmpegBinaryPath } from "./ipc/ffmpeg/binary";
import { browserIdentity, type PhoneDevice, phoneDevice, videoSize } from "./phone/devices";

const isolated = new WeakSet<Session>();
export function isDemoSession(s: Session) {
	return isolated.has(s);
}
let recording = false;

// This deterministic sample is also usable on offline installations.
const sample = `<!doctype html><meta charset="utf-8"><title>Showrun demo</title>
<style>
body{background:#f1f5fd;color:#17375a;font:22px system-ui;margin:85px auto;width:780px}
main{border:1px solid #d1d8e4;background:white;box-shadow:0 16px 54px #2540600c;padding:40px 60px;border-radius:24px}
h1{font-size:36px;letter-spacing:-1.5px;margin:0 0 26px}
label,select,summary,input{display:block;font:inherit}select,summary,input{margin:14px 0;padding:12px;border-radius:12px;border:1px solid #cad2e8}
summary{cursor:pointer;color:#fff;background:#3656cb}input{width:95%;accent-color:#3656cb}details{background:#f1f5fd;border-radius:12px}details label{padding:10px 24px}
</style><main><h1>Project library</h1>
<label>Find a project<input id="search" placeholder="Search"></label>
<label>Sort by<select id="sort"><option value="recent">Recently updated</option><option value="name">Project name</option></select></label>
<details><summary id="options">Display options</summary><label>Thumbnail size<input type="range" id="slider"></label></details></main>`;

// The same sample, laid out for a phone, with a list to swipe through.
const phoneSample = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Showrun demo</title>
<style>
body{background:#f1f5fd;color:#17375a;font:17px system-ui;margin:0;padding:calc(env(safe-area-inset-top) + 16px) 16px calc(env(safe-area-inset-bottom) + 16px)}
main{background:white;border:1px solid #d1d8e4;padding:20px;border-radius:20px}
h1{font-size:26px;letter-spacing:-.8px;margin:0 0 14px}
label,select,summary,input{display:block;font:inherit;width:100%;box-sizing:border-box}select,summary,input{margin:10px 0;padding:12px;border-radius:12px;border:1px solid #cad2e8}
summary{cursor:pointer;color:#fff;background:#3656cb}input{accent-color:#3656cb}details{background:#f1f5fd;border-radius:12px}details label{padding:8px 16px}
ul{list-style:none;margin:16px 0 0;padding:0}li{background:white;border:1px solid #d1d8e4;border-radius:14px;padding:16px;margin:0 0 10px}
</style><main><h1>Project library</h1>
<label>Find a project<input id="search" placeholder="Search"></label>
<label>Sort by<select id="sort"><option value="recent">Recently updated</option><option value="name">Project name</option></select></label>
<details><summary id="options">Display options</summary><label>Thumbnail size<input type="range" id="slider"></label></details></main>
<ul>${Array.from({ length: 24 }, (_, i) => `<li>Project ${i + 1}</li>`).join("")}</ul>`;

/** The page Showrun shows for the offline sample address. */
const samplePage = (phone?: PhoneDevice) =>
	"data:text/html;charset=utf-8," + encodeURIComponent(phone ? phoneSample : sample);

/** Makes the hidden browser a phone: its screen, its touch, its name and its safe areas. */
async function becomePhone(wc: WebContents, phone: PhoneDevice) {
	const send = (method: string, params: object) => wc.debugger.sendCommand(method, params);
	await send("Emulation.setDeviceMetricsOverride", {
		width: phone.width,
		height: phone.height,
		deviceScaleFactor: phone.ratio,
		mobile: true,
		screenOrientation: { type: "portraitPrimary", angle: 0 },
	});
	await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
	await send(
		"Emulation.setUserAgentOverride",
		browserIdentity(phone.style, process.versions.chrome.split(".")[0]),
	);
	await send("Emulation.setSafeAreaInsetsOverride", {
		insets: { top: phone.safeArea.top, bottom: phone.safeArea.bottom, left: 0, right: 0 },
	});
}

function browserDriver(
	wc: WebContents,
	script: Script,
	signal: AbortSignal,
	{ width, height }: Viewport = desktop,
): BrowserDriver {
	// Selectors and values are JSON data. The agent never supplies JavaScript.
	async function inspect(selector: string, value?: string) {
		const code = `(({selector,value})=>{
 if(!selector){const a=document.activeElement;return (a instanceof HTMLInputElement&&["text","search"].includes(a.type)&&!a.matches("[autocomplete*=password]"))||a instanceof HTMLTextAreaElement;}
 const el=document.querySelector(selector);
 if(!el||el.matches(":disabled,[inert]")||!el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return null;
 const r=el.getBoundingClientRect();
 const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
 if(x<0||x>=innerWidth||y<0||y>=innerHeight||!el.contains(document.elementFromPoint(x,y)))return null;
 if(value!==undefined){
 if(!(el instanceof HTMLSelectElement))return null;
 el.focus({preventScroll:true});
 const options=Array.from(el.options).filter(option=>!option.matches(":disabled"));
 const option=options.find(option=>option.value===value)??options.find(option=>option.label.trim()===value);
 if(!option)return null;
 el.selectedIndex=option.index;
 el.dispatchEvent(new Event("input",{bubbles:true}));
 el.dispatchEvent(new Event("change",{bubbles:true}));
 if(el.options[el.selectedIndex]!==option||el.value!==option.value||option.matches(":disabled"))return null;
 }
 return {x,y};
 })(${JSON.stringify({ selector, value })})`;
		return wc.executeJavaScriptInIsolatedWorld(1001, [{ code }]);
	}
	const findText = (label: Label): Promise<Found> =>
		wc.executeJavaScriptInIsolatedWorld(1001, [{ code: findLabel(label) }]);
	return {
		async locate(target) {
			const until = performance.now() + 5000;
			let found: Found = null;
			while (performance.now() < until) {
				const look = typeof target === "string" ? inspect(target) : findText(target);
				found = await look.catch(() => null);
				if (found && "x" in found) return found;
				await sleep(100, undefined, { signal });
			}
			if (typeof target !== "string" && target.isRead && target.at)
				return {
					x: Math.round(target.at.cx * (width - 1)),
					y: Math.round(target.at.cy * (height - 1)),
				};
			throw new DemoError(
				found
					? `The page shows ${sayTarget(target)} ${found.many} times. Say what is near it.`
					: `The page doesn't show ${sayTarget(target)}. Check its name, or scroll there first.`,
			);
		},
		async dispatch(input) {
			await wc.debugger.sendCommand("Input.dispatchMouseEvent", input);
		},
		async touch(input) {
			// Only touches: Input.synthesizeScrollGesture crashes Electron in a hidden window.
			await wc.debugger.sendCommand("Input.dispatchTouchEvent", input);
		},
		async select(selector, value) {
			if (!(await inspect(selector, value)))
				throw new DemoError("Use a native select and an existing option value.");
		},
		async type(text) {
			if (!(await inspect("")))
				throw new DemoError("Only text, search and textarea controls accept demo text.");
			await wc.debugger.sendCommand("Input.insertText", { text });
		},
		async navigate(path) {
			await wc.loadURL(new URL(path, script.url).href);
		},
	};
}

/** Records a web demo. `plan` is given when the script plays an earlier take's steps again. */
export async function recordDemo(
	script: Script,
	media: string,
	signal: AbortSignal,
	plan?: readonly PlannedStep[],
) {
	if (recording) return { error: "A browser demo is already running." };
	recording = true;
	const file = "demo-" + randomUUID() + ".mp4";
	const video = join(media, file);
	const cursor = video + ".cursor.json";
	const controller = new AbortController();
	const abort = () => controller.abort(new DemoError("Demo disconnected."));
	signal.addEventListener("abort", abort, { once: true });
	const timeout = setTimeout(
		() => controller.abort(new DemoError("Demo exceeded 3 minutes.")),
		180000,
	);
	let window: BrowserWindow | undefined;
	let encoder: ReturnType<typeof startDemoEncoder> | undefined;
	let scoped: Session | undefined;
	let saved = false;
	const destroy = () => {
		if (window && !window.isDestroyed()) window.destroy();
	};
	controller.signal.addEventListener("abort", destroy, { once: true });
	try {
		signal.throwIfAborted();
		validate(script);
		const phone = phoneDevice(script.device);
		const viewport = phone ? { width: phone.width, height: phone.height } : desktop;
		const binary = await getFfmpegBinaryPath();
		controller.signal.throwIfAborted();
		scoped = session.fromPartition("recordly-demo-" + randomUUID(), { cache: false });
		isolated.add(scoped);
		const allowed = restrictDemo(scoped, script.url, controller.signal);
		window = new BrowserWindow({
			...viewport,
			useContentSize: true,
			show: false,
			focusable: false,
			frame: false,
			webPreferences: {
				session: scoped,
				// Without its own scale a hidden window paints at the page's size in
				// points, which is too soft for a phone's video.
				offscreen: phone ? { deviceScaleFactor: phone.ratio } : true,
				backgroundThrottling: false,
				nodeIntegration: false,
				contextIsolation: true,
				sandbox: true,
				disableDialogs: true,
				webSecurity: true,
				webviewTag: false,
				disableHtmlFullscreenWindowResize: true,
			},
		});
		const wc = window.webContents;
		wc.setWindowOpenHandler(() => ({ action: "deny" }));
		wc.on("will-navigate", (event) => {
			if (!allowed(event.url)) event.preventDefault();
		});
		wc.on("will-redirect", (event) => {
			if (!allowed(event.url)) event.preventDefault();
		});
		wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
		wc.setAudioMuted(true);
		wc.setFrameRate(30);
		const page = script.url === "recordly:demo" ? samplePage(phone) : script.url;
		if (phone) {
			// A phone must be one before the page first loads, which reads its
			// size and name. DevTools need a page to attach to, so an empty one comes first.
			await wc.loadURL(BLANK_PAGE);
			wc.debugger.attach();
			await becomePhone(wc, phone);
			await wc.loadURL(page);
		} else {
			await wc.loadURL(page);
		}
		if (!allowed(wc.getURL())) throw new DemoError("Unsupported browser destination.");
		if (!phone) {
			// Electron needs an initialized renderer target before attaching DevTools.
			wc.debugger.attach();
			await wc.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
				...desktop,
				deviceScaleFactor: 1,
				mobile: false,
			});
		}
		await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
		await sleep(350, undefined, { signal: controller.signal });
		const first = await wc.capturePage(undefined, { stayHidden: true });
		if (first.isEmpty()) throw new DemoError("No frames received.");
		controller.signal.throwIfAborted();
		encoder = startDemoEncoder(
			binary,
			video,
			first,
			controller,
			phone ? videoSize(phone) : desktop,
		);
		wc.on("paint", (_event, _rect, image) => encoder?.paint(image));
		const played = await play(
			script,
			browserDriver(wc, script, controller.signal, viewport),
			encoder.clock,
			controller.signal,
			{ viewport, touch: Boolean(phone) },
		);
		const durationMs = await encoder.finish();
		controller.signal.throwIfAborted();
		await writeFile(cursor, JSON.stringify(played.samples), {
			flag: "wx",
			mode: 0o600,
			signal: controller.signal,
		});
		await writeStepsFile(video, stepsOfDemo(script, played, plan, viewport));
		controller.signal.throwIfAborted();
		saved = true;
		return { file, durationMs, actions: played.actions };
	} catch (e) {
		const cause = controller.signal.aborted ? controller.signal.reason : e;
		return {
			error:
				cause instanceof DemoError
					? cause.message
					: "Browser demo failed. Verify the public HTTPS page, actions and FFmpeg.",
		};
	} finally {
		clearTimeout(timeout);
		signal.removeEventListener("abort", abort);
		destroy();
		controller.abort();
		await encoder?.close();
		if (scoped) {
			if (scoped.protocol.isProtocolHandled("https")) scoped.protocol.unhandle("https");
			await Promise.allSettled([scoped.clearData(), scoped.closeAllConnections()]);
		}
		if (!saved && encoder)
			await Promise.allSettled([video, cursor, agentStepsPath(video)].map(unlink));
		recording = false;
	}
}
