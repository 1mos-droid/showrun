import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PUNCTUATION_KEYSYMS, splitChord } from "../../src/shared/keyChord";
import {
	getHyprlandSocketPath,
	parseHyprlandCursorPos,
	queryHyprland,
	type ScreenPoint,
} from "../ipc/cursor/linuxWaylandPointer";

// Desktop control for agents on Hyprland. Hyprland's socket moves the cursor
// in global logical coordinates, ydotoold's uinput device presses buttons and
// the wheel, wtype's virtual keyboard types, and grim takes screenshots.
// ydotoold's device is a kernel mouse, so the Wayland pointer capture records
// agent clicks exactly like physical ones.

const run = promisify(execFile);
const COMMAND_TIMEOUT_MS = 5000;
/** Long screenshot edge in pixels; larger images cost agents tokens without adding detail. */
export const MAX_SCREENSHOT_EDGE = 1568;
const GLIDE_FRAME_MS = 16;
/** wtype's delay between keystrokes when typing text. */
const TYPE_KEY_DELAY_MS = 12;

/**
 * Time allowed for typing text. wtype waits between keystrokes, so a fixed
 * timeout would kill it partway through any text longer than a few hundred
 * characters and leave half the text typed.
 */
export function typeTextTimeoutMs(text: string): number {
	return COMMAND_TIMEOUT_MS + [...text].length * TYPE_KEY_DELAY_MS * 3;
}

export type MouseButton = "left" | "right" | "middle";

export type Monitor = {
	name: string;
	/** Hyprland's monitor ID, which j/clients uses to say where a window is. */
	id?: number;
	focused: boolean;
	/** Global logical position and size, as Hyprland lays out the desktop. */
	x: number;
	y: number;
	width: number;
	height: number;
	/** Screenshot pixels per logical pixel. */
	imageScale: number;
};

type HyprlandMonitor = {
	id?: unknown;
	name?: unknown;
	focused?: unknown;
	x?: unknown;
	y?: unknown;
	width?: unknown;
	height?: unknown;
	scale?: unknown;
	transform?: unknown;
};

const finite = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value);

export function parseHyprlandMonitors(response: string): Monitor[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(response);
	} catch {
		return [];
	}
	if (!Array.isArray(parsed)) return [];
	const monitors: Monitor[] = [];
	for (const raw of parsed as HyprlandMonitor[]) {
		const { name, x, y, width, height, scale } = raw;
		if (typeof name !== "string" || ![x, y, width, height, scale].every(finite)) continue;
		if ((scale as number) <= 0) continue;
		// Odd transforms rotate the output by 90 or 270 degrees.
		const rotated = finite(raw.transform) && raw.transform % 2 === 1;
		const logicalWidth = (rotated ? (height as number) : (width as number)) / (scale as number);
		const logicalHeight =
			(rotated ? (width as number) : (height as number)) / (scale as number);
		monitors.push({
			name,
			...(finite(raw.id) ? { id: raw.id } : {}),
			focused: raw.focused === true,
			x: x as number,
			y: y as number,
			width: logicalWidth,
			height: logicalHeight,
			imageScale: Math.min(1, MAX_SCREENSHOT_EDGE / Math.max(logicalWidth, logicalHeight)),
		});
	}
	return monitors;
}

export type DesktopWindow = {
	/** Hyprland's window address, such as 0x55d1c0e4a2b0. */
	address: string;
	appClass: string;
	title: string;
	monitor: string;
	workspace: string;
	focused: boolean;
	/** One of Showrun's own windows. Other desktops leave those out. */
	own?: true;
};

type HyprlandClient = {
	address?: unknown;
	class?: unknown;
	title?: unknown;
	mapped?: unknown;
	hidden?: unknown;
	monitor?: unknown;
	workspace?: { name?: unknown };
	focusHistoryID?: unknown;
	pid?: unknown;
};

/** Visible windows from Hyprland's j/clients, with each one's monitor name. */
export function parseHyprlandClients(response: string, monitors: Monitor[]): DesktopWindow[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(response);
	} catch {
		return [];
	}
	if (!Array.isArray(parsed)) return [];
	const windows: DesktopWindow[] = [];
	for (const raw of parsed as HyprlandClient[]) {
		if (typeof raw.address !== "string" || !/^0x[0-9a-f]+$/i.test(raw.address)) continue;
		if (raw.mapped === false || raw.hidden === true) continue;
		// Hyprland reports a client's monitor by ID.
		const monitor =
			typeof raw.monitor === "number"
				? (monitors.find((candidate) => candidate.id === raw.monitor)?.name ?? "")
				: "";
		windows.push({
			address: raw.address,
			appClass: typeof raw.class === "string" ? raw.class : "",
			title: typeof raw.title === "string" ? raw.title : "",
			monitor,
			workspace: typeof raw.workspace?.name === "string" ? raw.workspace.name : "",
			focused: raw.focusHistoryID === 0,
			...(raw.pid === process.pid ? { own: true } : {}),
		});
	}
	return windows;
}

/** Where one of the windows in Hyprland's j/clients is. */
export function parseHyprlandClientBounds(response: string, address: string) {
	try {
		const clients = JSON.parse(response) as {
			address?: unknown;
			at?: unknown;
			size?: unknown;
		}[];
		const window = clients.find((client) => client.address === address);
		const [x, y, width, height] = [window?.at, window?.size].flat().map(Number);
		return width > 0 && height > 0 && Number.isFinite(x) && Number.isFinite(y)
			? { x, y, width, height }
			: null;
	} catch {
		return null;
	}
}

/** Converts a point in a monitor's screenshot to global logical coordinates. */
export function imageToGlobal(monitor: Monitor, point: ScreenPoint): ScreenPoint {
	return {
		x: Math.round(monitor.x + point.x / monitor.imageScale),
		y: Math.round(monitor.y + point.y / monitor.imageScale),
	};
}

export function globalToImage(monitor: Monitor, point: ScreenPoint): ScreenPoint {
	return {
		x: Math.round((point.x - monitor.x) * monitor.imageScale),
		y: Math.round((point.y - monitor.y) * monitor.imageScale),
	};
}

/** Eased intermediate cursor positions, so recordings show a glide instead of a jump. */
export function glidePath(from: ScreenPoint, to: ScreenPoint): ScreenPoint[] {
	const distance = Math.hypot(to.x - from.x, to.y - from.y);
	const durationMs = Math.min(600, Math.max(150, distance * 0.6));
	const steps = Math.max(1, Math.round(durationMs / GLIDE_FRAME_MS));
	const path: ScreenPoint[] = [];
	for (let step = 1; step <= steps; step++) {
		const t = step / steps;
		const eased = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
		path.push({
			x: Math.round(from.x + (to.x - from.x) * eased),
			y: Math.round(from.y + (to.y - from.y) * eased),
		});
	}
	return path;
}

const MODIFIERS: Record<string, string> = {
	ctrl: "ctrl",
	control: "ctrl",
	shift: "shift",
	alt: "alt",
	option: "alt",
	altgr: "altgr",
	super: "logo",
	meta: "logo",
	cmd: "logo",
	command: "logo",
	win: "logo",
	logo: "logo",
};

const KEY_ALIASES: Record<string, string> = {
	enter: "Return",
	return: "Return",
	esc: "Escape",
	escape: "Escape",
	tab: "Tab",
	backspace: "BackSpace",
	delete: "Delete",
	del: "Delete",
	insert: "Insert",
	space: "space",
	up: "Up",
	down: "Down",
	left: "Left",
	right: "Right",
	home: "Home",
	end: "End",
	pageup: "Page_Up",
	page_up: "Page_Up",
	pagedown: "Page_Down",
	page_down: "Page_Down",
	capslock: "Caps_Lock",
	print: "Print",
};

/**
 * Turns a chord such as "ctrl+shift+t" into wtype arguments. Keys use xkb
 * keysym names; common names (enter, esc, pageup, f5) are translated.
 */
export function chordToWtypeArgs(chord: string): string[] {
	const parts = splitChord(chord);
	const key = parts[parts.length - 1];
	const modifiers = parts.slice(0, -1).map((part) => {
		const modifier = MODIFIERS[part.toLowerCase()];
		if (!modifier) throw new Error(`Unknown modifier "${part}" in "${chord}"`);
		return modifier;
	});
	const lower = key.toLowerCase();
	const keysym =
		KEY_ALIASES[lower] ??
		PUNCTUATION_KEYSYMS[key] ??
		(/^f([1-9]|1[0-9]|2[0-4])$/.test(lower) ? key.toUpperCase() : key);
	if (!/^[A-Za-z0-9_]+$/.test(keysym) && [...keysym].length !== 1) {
		throw new Error(`Unknown key "${key}" in "${chord}"`);
	}
	return [
		...modifiers.flatMap((modifier) => ["-M", modifier]),
		"-k",
		keysym,
		...modifiers.reverse().flatMap((modifier) => ["-m", modifier]),
	];
}

const BUTTON_CODES: Record<MouseButton, number> = { left: 0x00, right: 0x01, middle: 0x02 };
const BUTTON_DOWN = 0x40;
const BUTTON_UP = 0x80;

export function ydotoolButton(button: MouseButton, phase: "click" | "down" | "up"): string {
	const code =
		BUTTON_CODES[button] |
		(phase === "click" ? BUTTON_DOWN | BUTTON_UP : phase === "down" ? BUTTON_DOWN : BUTTON_UP);
	return `0x${code.toString(16).toUpperCase().padStart(2, "0")}`;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function tool(
	command: string,
	args: string[],
	options?: { encoding?: "buffer"; timeoutMs?: number },
) {
	const { timeoutMs = COMMAND_TIMEOUT_MS, ...execOptions } = options ?? {};
	try {
		return await run(command, args, {
			timeout: timeoutMs,
			maxBuffer: 64 * 1024 * 1024,
			...execOptions,
		});
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") throw new Error(`${command} is not installed`);
		if ((error as { killed?: boolean }).killed) {
			throw new Error(`${command} did not finish within ${Math.round(timeoutMs / 1000)} s`);
		}
		const stderr = String((error as { stderr?: unknown }).stderr ?? "").trim();
		throw new Error(`${command} failed${stderr ? `: ${stderr}` : ""}`);
	}
}

/**
 * Hyprland's cursor dispatcher in each config syntax: Lua configs (0.57+)
 * evaluate dispatch arguments as Lua, hyprlang configs take the legacy form.
 */
export const CURSOR_MOVE_SYNTAXES = [
	(point: ScreenPoint) => `hl.dsp.cursor.move({x=${point.x}, y=${point.y}})`,
	(point: ScreenPoint) => `movecursor ${point.x} ${point.y}`,
];

/** Focusing a window, in the Lua (0.57+) and hyprlang dispatch syntaxes. */
export const FOCUS_WINDOW_SYNTAXES = [
	(address: string) => `hl.dsp.focus({window="address:${address}"})`,
	(address: string) => `focuswindow address:${address}`,
];

export class HyprlandDesktop {
	readonly name = "Hyprland";
	private cursorMove: ((point: ScreenPoint) => string) | null = null;

	private constructor(private readonly socketPath: string) {}

	/** Returns null outside a Hyprland session. */
	static detect(env: NodeJS.ProcessEnv = process.env): HyprlandDesktop | null {
		const socketPath = getHyprlandSocketPath(env);
		return socketPath ? new HyprlandDesktop(socketPath) : null;
	}

	private async request(command: string): Promise<string> {
		const response = await queryHyprland(this.socketPath, command);
		if (response === null) throw new Error(`Hyprland did not answer "${command}"`);
		return response;
	}

	private async dispatch(command: string) {
		const response = (await this.request(`dispatch ${command}`)).trim();
		if (response !== "ok") throw new Error(`Hyprland refused "${command}": ${response}`);
	}

	async monitors(): Promise<Monitor[]> {
		const monitors = parseHyprlandMonitors(await this.request("j/monitors"));
		if (monitors.length === 0) throw new Error("Hyprland reported no monitors");
		return monitors;
	}

	/** The named monitor, or the focused one. */
	async monitor(name?: string): Promise<Monitor> {
		const monitors = await this.monitors();
		const found = name
			? monitors.find((monitor) => monitor.name === name)
			: (monitors.find((monitor) => monitor.focused) ?? monitors[0]);
		if (!found) {
			throw new Error(
				`No monitor named "${name}". Monitors: ${monitors.map((m) => m.name).join(", ")}`,
			);
		}
		return found;
	}

	async windows(): Promise<DesktopWindow[]> {
		const [clients, monitors] = await Promise.all([this.request("j/clients"), this.monitors()]);
		return parseHyprlandClients(clients, monitors);
	}

	async windowBounds(address: string) {
		return parseHyprlandClientBounds(await this.request("j/clients"), address);
	}

	async cursor(): Promise<ScreenPoint> {
		const point = parseHyprlandCursorPos(await this.request("j/cursorpos"));
		if (!point) throw new Error("Hyprland did not report the cursor position");
		return point;
	}

	/**
	 * Captures a monitor at `scale` image pixels per logical pixel (the
	 * monitor's screenshot scale by default). JPEG is several times smaller
	 * than PNG, which matters for models and plans that count every image.
	 */
	async screenshot(
		monitor: Monitor,
		options: { scale?: number; format?: "png" | "jpeg"; quality?: number } = {},
	): Promise<Buffer> {
		const { scale = monitor.imageScale, format = "png", quality = 70 } = options;
		const args = ["-o", monitor.name, "-s", String(scale), "-t", format];
		if (format === "jpeg")
			args.push("-q", String(Math.round(Math.min(100, Math.max(1, quality)))));
		const { stdout } = await tool("grim", [...args, "-"], { encoding: "buffer" });
		return stdout as unknown as Buffer;
	}

	/** Brings a window to the front by its Hyprland address. */
	async focusWindow(address: string) {
		if (!/^0x[0-9a-f]+$/i.test(address)) throw new Error(`Bad window address "${address}"`);
		let failure: unknown;
		for (const syntax of FOCUS_WINDOW_SYNTAXES) {
			try {
				return await this.dispatch(syntax(address));
			} catch (error) {
				failure = error;
			}
		}
		throw failure;
	}

	private async moveCursor(point: ScreenPoint) {
		if (this.cursorMove) return this.dispatch(this.cursorMove(point));
		let failure: unknown;
		for (const syntax of CURSOR_MOVE_SYNTAXES) {
			try {
				await this.dispatch(syntax(point));
				this.cursorMove = syntax;
				return;
			} catch (error) {
				failure = error;
			}
		}
		throw failure;
	}

	async moveTo(target: ScreenPoint) {
		const from = await this.cursor();
		for (const point of glidePath(from, target)) {
			await this.moveCursor(point);
			await sleep(GLIDE_FRAME_MS);
		}
	}

	async click(button: MouseButton, count: number) {
		await tool("ydotool", [
			"click",
			"--repeat",
			String(count),
			"--next-delay",
			"60",
			ydotoolButton(button, "click"),
		]);
	}

	async drag(from: ScreenPoint, to: ScreenPoint) {
		await this.moveTo(from);
		await tool("ydotool", ["click", ydotoolButton("left", "down")]);
		try {
			await sleep(80);
			await this.moveTo(to);
			await sleep(80);
		} finally {
			await tool("ydotool", ["click", ydotoolButton("left", "up")]);
		}
	}

	/** Positive dy scrolls down, positive dx scrolls right, in wheel notches. */
	async scroll(dx: number, dy: number) {
		// REL_WHEEL counts up as positive, so negate for a down-positive API.
		await tool("ydotool", ["mousemove", "--wheel", "--", String(dx), String(-dy)]);
	}

	async typeText(text: string) {
		await tool("wtype", ["-d", String(TYPE_KEY_DELAY_MS), "--", text], {
			timeoutMs: typeTextTimeoutMs(text),
		});
	}

	async pressKeys(chord: string) {
		await tool("wtype", chordToWtypeArgs(chord));
	}
}
