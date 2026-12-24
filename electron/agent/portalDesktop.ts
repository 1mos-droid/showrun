import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import fs from "node:fs/promises";
import { type Chord, parseChord } from "../../src/shared/keyChord";
import type { ScreenPoint } from "../ipc/cursor/linuxWaylandPointer";
import type { AgentDesktop } from "./electronDesktop";
import { dragPath, GLIDE_FRAME_MS, glidePath, letterMs, turnWheel } from "./handPace";
import {
	type DesktopWindow,
	MAX_SCREENSHOT_EDGE,
	type Monitor,
	type MouseButton,
} from "./hyprlandDesktop";

// GNOME, KDE and other Wayland desktops, through the system's RemoteDesktop
// portal. Wayland lets no app move the pointer or read the screen on its own,
// so Showrun's portal helper asks the person once, in the system's own
// dialog, and the portal remembers the answer. Screens come from that
// session, screenshots from the Screenshot portal.

/** The person may take a while to answer the permission dialog. */
const READY_TIMEOUT_MS = 180_000;
const COMMAND_TIMEOUT_MS = 30_000;
/** How soon a declined or failed start may show the dialog again. */
const RETRY_AFTER_MS = 60_000;

/** Linux input codes for mouse buttons. */
export const BUTTON_CODES: Record<MouseButton, number> = { left: 272, right: 273, middle: 274 };

const MODIFIER_KEYSYMS = { ctrl: 0xffe3, shift: 0xffe1, alt: 0xffe9, super: 0xffeb } as const;

const NAMED_KEYSYMS: Record<string, number> = {
	enter: 0xff0d,
	escape: 0xff1b,
	tab: 0xff09,
	backspace: 0xff08,
	delete: 0xffff,
	insert: 0xff63,
	space: 0x20,
	up: 0xff52,
	down: 0xff54,
	left: 0xff51,
	right: 0xff53,
	home: 0xff50,
	end: 0xff57,
	pageup: 0xff55,
	pagedown: 0xff56,
	capslock: 0xffe5,
	print: 0xff61,
};

/** The X keysym for one character, as the portal expects. */
export function charKeysym(char: string): number {
	if (char === "\n" || char === "\r") return 0xff0d;
	if (char === "\t") return 0xff09;
	const code = char.codePointAt(0);
	if (code === undefined) throw new Error("Empty character");
	// Latin-1 keysyms are the code points; everything else is 0x01000000 + code point.
	if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) return code;
	return 0x01000000 + code;
}

export function chordKeysyms(chord: Chord): { modifiers: number[]; key: number } {
	const fn = /^f(\d+)$/.exec(chord.key);
	const key =
		NAMED_KEYSYMS[chord.key] ??
		(fn
			? 0xffbe + Number(fn[1]) - 1
			: [...chord.key].length === 1
				? charKeysym(chord.key)
				: null);
	if (key === null) throw new Error(`Cannot press "${chord.key}" here`);
	return { modifiers: chord.modifiers.map((modifier) => MODIFIER_KEYSYMS[modifier]), key };
}

export type PortalStream = {
	node: number;
	id?: string | null;
	position?: [number, number] | null;
	size?: [number, number] | null;
};

/** Monitors from the portal's streams, in the compositor's layout. */
export function streamMonitors(streams: PortalStream[]): Array<Monitor & { node: number }> {
	let nextX = 0;
	return streams.map((stream, index) => {
		const [width, height] = stream.size ?? [1920, 1080];
		// Streams without a position sit side by side.
		const [x, y] = stream.position ?? [nextX, 0];
		nextX = Math.max(nextX, x + width);
		return {
			name: `screen-${index + 1}`,
			id: stream.node,
			node: stream.node,
			focused: false,
			x,
			y,
			width,
			height,
			imageScale: Math.min(1, MAX_SCREENSHOT_EDGE / Math.max(width, height)),
		};
	});
}

/** What the screenshot code needs from an image library, so tests can stand in for Electron. */
export type PortalImage = {
	width: number;
	height: number;
	crop(rect: { x: number; y: number; width: number; height: number }): PortalImage;
	resize(size: { width: number; height: number }): PortalImage;
	toPNG(): Buffer;
	toJPEG(quality: number): Buffer;
};

type Reply = { id?: number; ok?: boolean; error?: string; path?: string };

/** Answers one command per line from the portal helper. */
export type PortalHelper = {
	ready: Promise<PortalStream[]>;
	send(command: Record<string, unknown>): Promise<Reply>;
	close(): void;
	/** False once the helper has exited or given up. */
	alive?(): boolean;
};

export function startPortalHelper(
	binaryPath: string,
	spawnHelper: () => ChildProcessWithoutNullStreams = () =>
		spawn(binaryPath, ["--remote-desktop"], { stdio: "pipe" }),
	readyTimeoutMs = READY_TIMEOUT_MS,
): PortalHelper {
	const child = spawnHelper();
	const pending = new Map<
		number,
		{ resolve: (reply: Reply) => void; reject: (error: Error) => void }
	>();
	let nextId = 1;
	let buffer = "";
	let stderr = "";
	let failure: Error | null = null;
	let markReady: (streams: PortalStream[]) => void = () => undefined;
	let markFailed: (error: Error) => void = () => undefined;
	const ready = new Promise<PortalStream[]>((resolve, reject) => {
		markReady = resolve;
		markFailed = reject;
	});
	// Callers that never await `ready` should not see an unhandled rejection.
	ready.catch(() => undefined);
	const timer = setTimeout(
		() => fail(new Error("Nobody answered the system's remote control dialog")),
		readyTimeoutMs,
	);
	timer.unref?.();
	function fail(error: Error) {
		if (failure) return;
		failure = error;
		clearTimeout(timer);
		markFailed(error);
		for (const entry of pending.values()) entry.reject(error);
		pending.clear();
		child.kill();
	}
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (chunk: string) => {
		buffer += chunk;
		let newline = buffer.indexOf("\n");
		while (newline >= 0) {
			const line = buffer.slice(0, newline).trim();
			buffer = buffer.slice(newline + 1);
			newline = buffer.indexOf("\n");
			if (!line) continue;
			let message: Reply & { ready?: boolean; streams?: PortalStream[] };
			try {
				message = JSON.parse(line);
			} catch {
				continue;
			}
			if (message.ready) {
				clearTimeout(timer);
				markReady(message.streams ?? []);
			} else if (typeof message.id === "number") {
				const entry = pending.get(message.id);
				pending.delete(message.id);
				if (message.error) entry?.reject(new Error(message.error));
				else entry?.resolve(message);
			}
		}
	});
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk: string) => {
		stderr = (stderr + chunk).slice(-2000);
	});
	child.on("error", (error) =>
		fail(new Error(`Could not start the portal helper: ${error.message}`)),
	);
	// A helper that exits mid-write would otherwise throw EPIPE at Showrun.
	child.stdin.on("error", (error) =>
		fail(new Error(`The portal helper stopped: ${error.message}`)),
	);
	child.on("exit", (code) => {
		const reason = stderr
			.split("\n")
			.find((line) => line.startsWith("ERROR:"))
			?.slice("ERROR:".length);
		fail(
			new Error(
				code === 4
					? "Remote control was declined in the system dialog"
					: (reason ?? "The portal helper stopped"),
			),
		);
	});
	return {
		ready,
		async send(command) {
			await ready;
			if (failure) throw failure;
			const id = nextId++;
			return await new Promise<Reply>((resolve, reject) => {
				const timeout = setTimeout(() => {
					pending.delete(id);
					reject(new Error("The portal did not answer"));
				}, COMMAND_TIMEOUT_MS);
				timeout.unref?.();
				pending.set(id, {
					resolve: (reply) => {
						clearTimeout(timeout);
						resolve(reply);
					},
					reject: (error) => {
						clearTimeout(timeout);
						reject(error);
					},
				});
				child.stdin.write(`${JSON.stringify({ id, ...command })}\n`);
			});
		},
		close() {
			clearTimeout(timer);
			child.stdin.end();
			child.kill();
		},
		alive: () => failure === null,
	};
}

export type PortalDesktopOptions = {
	startHelper: () => PortalHelper;
	/**
	 * The whole desktop's layout, which the Screenshot portal captures even
	 * when the person shared only some screens. Falls back to the shared ones.
	 */
	desktopBounds?: () => { x: number; y: number; width: number; height: number } | null;
	decodeImage(data: Buffer): PortalImage;
	readFile?: (path: string) => Promise<Buffer>;
	/** Removes the screenshot file the portal wrote for this request. */
	removeFile?: (path: string) => Promise<void>;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
};

export class PortalDesktop implements AgentDesktop {
	readonly name = "Wayland";
	/** The system's own dialog chooses what to record here. */
	readonly sourcePicker = "system" as const;
	private helper: PortalHelper | null = null;
	private lastFailure: number | null = null;
	private pointer: ScreenPoint | null = null;
	private readonly sleep: (ms: number) => Promise<void>;
	private readonly now: () => number;

	constructor(private readonly options: PortalDesktopOptions) {
		this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
		this.now = options.now ?? Date.now;
	}

	/** Starts the portal session now, so the dialog appears while the person is there. */
	prepare() {
		void this.session().catch(() => undefined);
	}

	close() {
		this.helper?.close();
		this.helper = null;
	}

	private async session() {
		if (!this.helper) {
			if (this.lastFailure !== null && this.now() - this.lastFailure < RETRY_AFTER_MS)
				throw new Error(
					"Remote control is not allowed yet. Ask the user to turn Desktop control off and on in Showrun, then allow it in the system dialog.",
				);
			this.helper = this.options.startHelper();
		}
		const helper = this.helper;
		try {
			return { helper, streams: await helper.ready };
		} catch (error) {
			if (this.helper === helper) this.helper = null;
			this.lastFailure = this.now();
			throw error;
		}
	}

	private async run(command: Record<string, unknown>) {
		const { helper } = await this.session();
		try {
			return await helper.send(command);
		} catch (error) {
			// A helper that crashed is started again on the next action. The portal's
			// restore token brings the session back without asking the person again.
			if (helper.alive && !helper.alive() && this.helper === helper) this.helper = null;
			throw error;
		}
	}

	private async layout() {
		return streamMonitors((await this.session()).streams);
	}

	async monitors(): Promise<Monitor[]> {
		const monitors = await this.layout();
		const at = this.pointer ?? (await this.cursor());
		const focused = monitors.find((monitor) => contains(monitor, at)) ?? monitors[0];
		return monitors.map(({ node: _node, ...monitor }) => ({
			...monitor,
			focused: monitor.id === focused.id,
		}));
	}

	async monitor(name?: string): Promise<Monitor> {
		const monitors = await this.monitors();
		const found = name
			? monitors.find((monitor) => monitor.name === name)
			: (monitors.find((monitor) => monitor.focused) ?? monitors[0]);
		if (!found)
			throw new Error(
				`No monitor named "${name}". Monitors: ${monitors.map((m) => m.name).join(", ")}`,
			);
		return found;
	}

	async windows(): Promise<DesktopWindow[]> {
		// Wayland keeps the window list from apps; the system dialog lists them instead.
		return [];
	}

	async cursor(): Promise<ScreenPoint> {
		if (this.pointer) return this.pointer;
		// Wayland does not tell apps where the pointer is; start from the first screen's middle.
		const [first] = await this.layout();
		return { x: first.x + first.width / 2, y: first.y + first.height / 2 };
	}

	async screenshot(
		monitor: Monitor,
		options: { scale?: number; format?: "png" | "jpeg"; quality?: number } = {},
	): Promise<Buffer> {
		const { scale = monitor.imageScale, format = "png", quality = 70 } = options;
		const requestedAt = this.now();
		const reply = await this.run({ op: "screenshot" });
		if (!reply.path) throw new Error("The screenshot portal gave no file");
		const data = await (this.options.readFile ?? fs.readFile)(reply.path);
		await this.removeScreenshot(reply.path, requestedAt);
		const image = this.options.decodeImage(data);
		// The portal shoots the whole desktop, every screen, shared or not; cut
		// out this monitor.
		const monitors = await this.layout();
		const desktop = this.options.desktopBounds?.() ?? null;
		const left = Math.min(desktop?.x ?? Infinity, ...monitors.map((m) => m.x));
		const top = Math.min(desktop?.y ?? Infinity, ...monitors.map((m) => m.y));
		const right = Math.max(
			desktop ? desktop.x + desktop.width : -Infinity,
			...monitors.map((m) => m.x + m.width),
		);
		const bottom = Math.max(
			desktop ? desktop.y + desktop.height : -Infinity,
			...monitors.map((m) => m.y + m.height),
		);
		const ratioX = image.width / (right - left);
		const ratioY = image.height / (bottom - top);
		const wholeDesktop =
			monitor.x === left &&
			monitor.y === top &&
			monitor.width === right - left &&
			monitor.height === bottom - top;
		const cropped = !wholeDesktop
			? image.crop({
					x: Math.round((monitor.x - left) * ratioX),
					y: Math.round((monitor.y - top) * ratioY),
					width: Math.round(monitor.width * ratioX),
					height: Math.round(monitor.height * ratioY),
				})
			: image;
		const sized = cropped.resize({
			width: Math.max(1, Math.round(monitor.width * scale)),
			height: Math.max(1, Math.round(monitor.height * scale)),
		});
		return format === "jpeg" ? sized.toJPEG(quality) : sized.toPNG();
	}

	/** Deletes the file the portal wrote for this screenshot, and only that file. */
	private async removeScreenshot(path: string, requestedAt: number) {
		try {
			if (this.options.removeFile) return await this.options.removeFile(path);
			const stat = await fs.stat(path);
			if (stat.isFile() && stat.mtimeMs >= requestedAt - 2000) await fs.unlink(path);
		} catch {
			// Leaving the file is harmless.
		}
	}

	private async moveOne(point: ScreenPoint) {
		const monitors = await this.layout();
		const monitor =
			monitors.find((m) => contains(m, point)) ??
			monitors.reduce((best, m) =>
				distanceTo(m, point) < distanceTo(best, point) ? m : best,
			);
		const x = clamp(point.x - monitor.x, 0, monitor.width - 1);
		const y = clamp(point.y - monitor.y, 0, monitor.height - 1);
		await this.run({ op: "move", stream: monitor.node, x, y });
		this.pointer = { x: monitor.x + x, y: monitor.y + y };
	}

	private async glide(points: ScreenPoint[]) {
		for (const [index, point] of points.entries()) {
			await this.moveOne(point);
			if (index + 1 < points.length) await this.sleep(GLIDE_FRAME_MS);
		}
	}

	async moveTo(target: ScreenPoint) {
		await this.glide(glidePath(await this.cursor(), target, await this.layout()));
	}

	private async button(button: MouseButton, pressed: boolean) {
		await this.run({ op: "button", button: BUTTON_CODES[button], pressed });
	}

	async click(button: MouseButton, count: number) {
		for (let n = 0; n < count; n++) {
			await this.button(button, true);
			await this.button(button, false);
			if (n + 1 < count) await this.sleep(60);
		}
	}

	async drag(from: ScreenPoint, to: ScreenPoint) {
		await this.moveTo(from);
		await this.button("left", true);
		try {
			await this.sleep(80);
			await this.glide(dragPath(from, to));
			await this.sleep(80);
		} finally {
			await this.button("left", false);
		}
	}

	async scroll(dx: number, dy: number) {
		const turn = async (x: number, y: number) => {
			if (y) await this.run({ op: "axis", horizontal: false, steps: y });
			if (x) await this.run({ op: "axis", horizontal: true, steps: x });
		};
		await turnWheel(dx, dy, turn, (ms) => this.sleep(ms));
	}

	private async key(keysym: number, pressed: boolean) {
		await this.run({ op: "keysym", keysym, pressed });
	}

	async typeText(text: string) {
		const pauseMs = letterMs(text);
		for (const char of text.replace(/\r\n/g, "\n")) {
			const keysym = charKeysym(char);
			await this.key(keysym, true);
			await this.key(keysym, false);
			await this.sleep(pauseMs);
		}
	}

	async pressKeys(chord: string) {
		const { modifiers, key } = chordKeysyms(parseChord(chord));
		for (const modifier of modifiers) await this.key(modifier, true);
		try {
			await this.key(key, true);
			await this.key(key, false);
		} finally {
			for (const modifier of [...modifiers].reverse()) await this.key(modifier, false);
		}
	}

	async focusWindow(_address: string): Promise<void> {
		throw new Error(
			"Wayland does not let apps bring a window forward. Click the window instead, or use alt+tab.",
		);
	}
}

function contains(monitor: Monitor, point: ScreenPoint) {
	return (
		point.x >= monitor.x &&
		point.x < monitor.x + monitor.width &&
		point.y >= monitor.y &&
		point.y < monitor.y + monitor.height
	);
}

function distanceTo(monitor: Monitor, point: ScreenPoint) {
	const dx = Math.max(monitor.x - point.x, 0, point.x - (monitor.x + monitor.width - 1));
	const dy = Math.max(monitor.y - point.y, 0, point.y - (monitor.y + monitor.height - 1));
	return Math.hypot(dx, dy);
}

function clamp(value: number, min: number, max: number) {
	return Math.min(max, Math.max(min, value));
}
