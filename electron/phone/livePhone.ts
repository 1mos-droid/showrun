import { randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BrowserWindow, type Session, session } from "electron";
import { type AgentStepsTarget, agentStepsPath } from "../../src/shared/agentSteps";
import type { AgentRecordingControl } from "../agent/recordingControl";
import { createStepLog } from "../agent/stepLog";
import { markDemoSession, samplePage } from "../agentDemo";
import { startDemoEncoder } from "../agentDemoEncoder";
import { BLANK_PAGE, demoURL, restrictDemo } from "../agentDemoNetwork";
import { DemoError, type Sample } from "../agentDemoScript";
import { getFfmpegBinaryPath } from "../ipc/ffmpeg/binary";
import {
	getRecordingSessionManifestPath,
	persistRecordingSessionManifest,
} from "../ipc/project/session";
import { getTelemetryPathForVideo } from "../ipc/utils";
import { type PhoneDevice, phoneChoices, phoneDevice, videoSize } from "./devices";
import { NOTCH_PX } from "./gestures";
import { type FingerEvent, PhoneDesktop, type PhoneScreen } from "./phoneDesktop";
import { createPhoneGlass } from "./phoneGlass";
import { keyEvents } from "./phoneKeys";
import { becomePhone } from "./phoneWindow";

// A built-in phone that agents use step by step, as they use the desktop:
// they look at it, tap, type and swipe, and record it with start_recording.
// It is a hidden browser with the same rules as a web demo: a public HTTPS
// site or Showrun's offline sample, nothing sent but page requests, and no
// sign-in. The person doesn't see it; a finished take opens in their editor.

/** A phone nobody uses closes, with its page. */
const IDLE_MS = 30 * 60_000;
/** A take stops by itself after this long. */
export const LONGEST_TAKE_MS = 10 * 60_000;
/** Enough pointer samples for the longest take at the glide's frame rate. */
const MAX_SAMPLES = 60_000;

type Open = {
	phone: PhoneDevice;
	url: string;
	window: BrowserWindow;
	scoped: Session;
	controller: AbortController;
	desktop: PhoneDesktop;
	glass: ReturnType<typeof createPhoneGlass>;
};

type Take = {
	video: string;
	url: string;
	phone: PhoneDevice;
	encoder: ReturnType<typeof startDemoEncoder>;
	controller: AbortController;
	samples: Sample[];
	limit: NodeJS.Timeout;
};

export type LivePhone = ReturnType<typeof createLivePhone>;

export function createLivePhone(options: {
	/** Where takes are saved. */
	recordingsDir(): Promise<string>;
	/** Opens a finished take in the person's editor. */
	openTake(videoPath: string): unknown;
	/** What the editor shows of a take's steps. */
	editedSteps?: AgentRecordingControl["editedSteps"];
}) {
	let open: Open | null = null;
	/** Why it closed by itself, until an agent opens a new one or closes it. */
	let lost: string | null = null;
	let take: Take | null = null;
	let starting = false;
	let stopping: Promise<void> | null = null;
	let idle: NodeJS.Timeout | undefined;
	/** The pointer of the take whose steps are being saved. */
	let saving: Sample[] = [];

	const area = () =>
		open ? { x: 0, y: 0, width: open.phone.width, height: open.phone.height } : null;

	const steps = createStepLog({
		elapsedMs: () => take?.encoder.clock() ?? 0,
		area,
		source: (): AgentStepsTarget | undefined =>
			take
				? {
						kind: "web",
						url: take.url,
						size: { width: take.phone.width, height: take.phone.height },
						device: take.phone.id,
					}
				: undefined,
		cursor: async () => saving,
		notchPx: NOTCH_PX,
	});

	function finger({ at, kind }: FingerEvent) {
		if (!take || take.samples.length >= MAX_SAMPLES) return;
		take.samples.push({
			timeMs: take.encoder.clock(),
			cx: at.x / take.phone.width,
			cy: at.y / take.phone.height,
			interactionType: kind,
			cursorType: "arrow",
		});
	}

	function rest() {
		clearTimeout(idle);
		if (!open) return;
		idle = setTimeout(() => {
			if (take || starting) return rest();
			lost = "The phone closed because nobody used it for half an hour.";
			void shut();
		}, IDLE_MS);
		idle.unref?.();
	}

	async function release(phone: Open) {
		phone.controller.abort();
		if (!phone.window.isDestroyed()) phone.window.destroy();
		const { scoped } = phone;
		if (scoped.protocol.isProtocolHandled("https")) scoped.protocol.unhandle("https");
		await Promise.allSettled([scoped.clearData(), scoped.closeAllConnections()]);
	}

	async function openPage(url: string, device: string) {
		const phone = phoneDevice(device);
		if (!phone)
			throw new Error(`Showrun has no phone called "${device}". Possible: ${phoneChoices()}`);
		if (url !== "recordly:demo") demoURL(url);
		if (take || starting) throw new Error("Stop the recording on the phone first.");
		const controller = new AbortController();
		const scoped = session.fromPartition(`showrun-phone-${randomUUID()}`, { cache: false });
		markDemoSession(scoped);
		const allowed = restrictDemo(scoped, url, controller.signal);
		const window = new BrowserWindow({
			width: phone.width,
			height: phone.height,
			useContentSize: true,
			show: false,
			focusable: false,
			frame: false,
			webPreferences: {
				session: scoped,
				offscreen: { deviceScaleFactor: phone.ratio },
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
		const send = (method: string, params: object) => wc.debugger.sendCommand(method, params);
		const glass = createPhoneGlass(wc, (image) => {
			if (open === opened) take?.encoder.paint(image);
		});
		const screen: PhoneScreen = {
			touch: glass.touch,
			capture: glass.picture,
			insertText: (text) => send("Input.insertText", { text }),
			async key(chord) {
				for (const event of keyEvents(chord)) await send("Input.dispatchKeyEvent", event);
			},
		};
		const desktop = new PhoneDesktop(phone, screen, finger);
		const opened: Open = { phone, url, window, scoped, controller, desktop, glass };
		try {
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
			// It must be a phone before the page first loads, which reads its size and name.
			await wc.loadURL(BLANK_PAGE);
			wc.debugger.attach();
			await becomePhone(wc, phone);
			await send("Emulation.setFocusEmulationEnabled", { enabled: true });
			try {
				await wc.loadURL(url === "recordly:demo" ? samplePage(phone) : url);
			} catch {
				throw new DemoError(
					`The phone could not open that page. Check the address.${open ? ` It still shows ${open.url}.` : ""}`,
				);
			}
			if (!allowed(wc.getURL())) throw new DemoError("Unsupported browser destination.");
			// A page that crashed keeps what was recorded of it, and closes.
			wc.once("render-process-gone", () => {
				if (open !== opened) return;
				lost = `The page crashed and the phone closed.${take ? " What was recorded until then opens in the user's Showrun." : ""}`;
				void stop()
					.then(shut)
					.catch(() => undefined);
			});
			// The last phone stays until this one works, or the agent's next tap would
			// be on the person's own screen.
			await shut();
			open = opened;
			lost = null;
			rest();
			return opened;
		} catch (error) {
			await release(opened);
			throw error;
		}
	}

	async function discard(video: string) {
		await Promise.allSettled(
			[
				video,
				getTelemetryPathForVideo(video),
				agentStepsPath(video),
				getRecordingSessionManifestPath(video),
			].map((file) => unlink(file)),
		);
	}

	async function begin() {
		const phone = open;
		if (!phone) throw new Error("The phone is closed.");
		const binary = await getFfmpegBinaryPath();
		const video = join(await options.recordingsDir(), `phone-${randomUUID()}.mp4`);
		const first = await phone.glass.picture();
		if (first.isEmpty()) throw new Error("The phone's screen is still empty.");
		const controller = new AbortController();
		const encoder = startDemoEncoder(binary, video, first, controller, videoSize(phone.phone));
		const running: Take = {
			video,
			url: phone.url,
			phone: phone.phone,
			encoder,
			controller,
			samples: [],
			limit: setTimeout(() => void stop(), LONGEST_TAKE_MS),
		};
		running.limit.unref?.();
		take = running;
		// The encoder stopped by itself: the take is lost, and says so in the log.
		controller.signal.addEventListener("abort", () => {
			if (take !== running || stopping) return;
			console.error("[phone] The take could not be encoded:", controller.signal.reason);
			take = null;
			clearTimeout(running.limit);
			steps.end();
			void encoder.close().then(() => discard(video));
		});
		steps.begin();
		finger({ at: await phone.desktop.cursor(), kind: "move" });
	}

	function stop() {
		const running = take;
		if (!running) return Promise.resolve();
		stopping ??= (async () => {
			clearTimeout(running.limit);
			let saved = false;
			try {
				steps.end();
				await running.encoder.finish();
				await writeFile(
					getTelemetryPathForVideo(running.video),
					JSON.stringify(running.samples),
					{ flag: "wx", mode: 0o600 },
				);
				saving = running.samples;
				await steps.save(running.video);
				// The editor opens it dressed for a phone.
				await persistRecordingSessionManifest({
					videoPath: running.video,
					webcamPath: null,
					timeOffsetMs: 0,
					phoneDevice: running.phone.id,
				});
				saved = true;
			} catch (error) {
				console.error("[phone] The take could not be saved:", error);
			} finally {
				await running.encoder.close();
				if (!saved) await discard(running.video);
				take = null;
			}
			if (saved) await options.openTake(running.video);
		})().finally(() => {
			stopping = null;
		});
		return stopping;
	}

	async function shut() {
		clearTimeout(idle);
		const last = open;
		open = null;
		if (last) await release(last);
		return last !== null;
	}

	async function close() {
		if (take || starting) throw new Error("Stop the recording on the phone first.");
		const wasLost = lost !== null;
		lost = null;
		return (await shut()) || wasLost;
	}

	const recording: AgentRecordingControl = {
		isRecording: () => take !== null,
		steps,
		selectSource: async (target) => target.kind === "screen" && open !== null,
		requestStart() {
			if (!open || take || starting) return false;
			starting = true;
			void begin()
				.catch((error) => console.error("[phone] The take could not start:", error))
				.finally(() => {
					starting = false;
				});
			return true;
		},
		requestStop() {
			void stop();
		},
		...(options.editedSteps ? { editedSteps: options.editedSteps } : {}),
	};

	return {
		isOpen: () => open !== null,
		/** Opens a page on a phone, in place of one that is open. */
		open: openPage,
		close,
		/** The open phone as a desktop for the agent's tools. */
		desktop: () => open?.desktop ?? null,
		/** Why the phone closed by itself, while the agent may think it is still open. */
		lost: () => lost,
		/** What the open phone shows. */
		about: () => (open ? { phone: open.phone, url: open.url } : null),
		recording,
		/** Keeps it open while an agent uses it. */
		used: rest,
	};
}
