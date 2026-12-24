import type { Chord } from "../../src/shared/keyChord";
import { parseChord } from "../../src/shared/keyChord";
import type { ScreenPoint } from "../ipc/cursor/linuxWaylandPointer";
import { dragPath, GLIDE_FRAME_MS, glidePath, turnWheel } from "./handPace";
import {
	type DesktopWindow,
	MAX_SCREENSHOT_EDGE,
	type Monitor,
	type MouseButton,
} from "./hyprlandDesktop";
import type { TextBox } from "./screenText";

// Desktop control on desktops other than Hyprland. Electron itself knows the
// displays, the cursor and how to take screenshots on Windows, macOS and X11;
// an input driver per desktop moves the mouse and types. Points here are in
// Electron's display coordinates (DIP); drivers convert to their own.

/** What every desktop offers an agent. Hyprland and Electron desktops both implement it. */
export interface AgentDesktop {
	/** A short name for messages, such as "Windows" or "X11". */
	readonly name: string;
	monitors(): Promise<Monitor[]>;
	monitor(name?: string): Promise<Monitor>;
	windows(): Promise<DesktopWindow[]>;
	cursor(): Promise<ScreenPoint>;
	screenshot(
		monitor: Monitor,
		options?: { scale?: number; format?: "png" | "jpeg"; quality?: number },
	): Promise<Buffer>;
	moveTo(target: ScreenPoint): Promise<void>;
	click(button: MouseButton, count: number): Promise<void>;
	drag(from: ScreenPoint, to: ScreenPoint): Promise<void>;
	scroll(dx: number, dy: number): Promise<void>;
	typeText(text: string): Promise<void>;
	pressKeys(chord: string): Promise<void>;
	focusWindow(address: string): Promise<void>;
	/** Where a window is, on desktops that tell. */
	windowBounds?(address: string): Promise<TextBox | null>;
	/** Gives a window another size, on desktops that allow it. */
	resizeWindow?(address: string, size: { width: number; height: number }): Promise<void>;
	/**
	 * Who chooses what gets recorded: Showrun itself, or the system's own
	 * dialog. Hyprland has its own picker set-up and leaves this out.
	 */
	readonly sourcePicker?: "showrun" | "system";
	/** Releases helpers when desktop control turns off. */
	close?(): void;
}

/** Moves the pointer and types on one kind of desktop. */
export interface InputDriver {
	/** Moves through the points in order, pausing `frameMs` between them. */
	glide(points: ScreenPoint[], frameMs: number): Promise<void>;
	button(button: MouseButton, action: "click" | "down" | "up", count?: number): Promise<void>;
	/** Wheel notches; positive dy scrolls down, positive dx right. */
	scroll(dx: number, dy: number): Promise<void>;
	/** Types letter after letter, at the pace of a hand. */
	type(text: string): Promise<void>;
	keys(chord: Chord): Promise<void>;
	focus(window: DesktopWindow): Promise<void>;
	/** Gives a window another size, in display points, where the recorder can't. */
	resize?(address: string, size: { width: number; height: number }): Promise<void>;
	/**
	 * Where the pointer is, in display coordinates, when the desktop can say
	 * better than Electron. On X11 Electron only knows the last position its
	 * own windows saw.
	 */
	cursor?(): Promise<ScreenPoint>;
	/** Releases a long-running helper, if the driver keeps one. */
	close?(): void;
}

/** The parts of Electron this needs, passed in so tests can stand in for them. */
export type ElectronDisplays = {
	getAllDisplays(): Array<{
		id: number;
		label?: string;
		bounds: { x: number; y: number; width: number; height: number };
		scaleFactor: number;
	}>;
	getCursorScreenPoint(): ScreenPoint;
	getDisplayNearestPoint(point: ScreenPoint): { id: number };
};

export type CapturedScreen = {
	displayId: string;
	toPNG(): Buffer;
	toJPEG(quality: number): Buffer;
};

export type ElectronDesktopOptions = {
	name: string;
	displays: ElectronDisplays;
	/** Screenshots of every screen at the given size. */
	captureScreens(size: { width: number; height: number }): Promise<CapturedScreen[]>;
	/** Recordable windows, as the source list shows them. */
	listWindows(): Promise<Array<{ id: string; name: string; appName?: string }>>;
	/** Where one of them is, in display coordinates. */
	windowBounds?(id: string): Promise<TextBox | null>;
	resizeWindow?(id: string, size: { width: number; height: number }): Promise<unknown>;
	input: InputDriver;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Monitor names agents can type: the display's label, unique, else "display-<id>". */
export function monitorNames(displays: Array<{ id: number; label?: string }>): Map<number, string> {
	const names = new Map<number, string>();
	const used = new Set<string>();
	for (const display of displays) {
		const label = display.label?.trim().replace(/\s+/g, " ") || "";
		const base = label && !used.has(label) ? label : `display-${display.id}`;
		used.add(base);
		names.set(display.id, base);
	}
	return names;
}

export class ElectronDesktop implements AgentDesktop {
	readonly name: string;
	readonly sourcePicker = "showrun" as const;

	constructor(private readonly options: ElectronDesktopOptions) {
		this.name = options.name;
	}

	async monitors(): Promise<Monitor[]> {
		const displays = this.options.displays.getAllDisplays();
		if (displays.length === 0) throw new Error("No displays were found");
		const names = monitorNames(displays);
		const focusedId = this.options.displays.getDisplayNearestPoint(await this.cursor()).id;
		return displays.map((display) => ({
			name: names.get(display.id) ?? `display-${display.id}`,
			id: display.id,
			focused: display.id === focusedId,
			x: display.bounds.x,
			y: display.bounds.y,
			width: display.bounds.width,
			height: display.bounds.height,
			imageScale: Math.min(
				1,
				MAX_SCREENSHOT_EDGE / Math.max(display.bounds.width, display.bounds.height),
			),
		}));
	}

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
		const windows = await this.options.listWindows();
		return windows.map((window) => ({
			address: window.id,
			appClass: window.appName ?? "",
			title: window.name,
			monitor: "",
			workspace: "",
			focused: false,
		}));
	}

	async windowBounds(address: string) {
		return (await this.options.windowBounds?.(address)) ?? null;
	}

	async resizeWindow(address: string, size: { width: number; height: number }) {
		if (!this.options.resizeWindow) throw new Error("Windows can't be resized here");
		await this.options.resizeWindow(address, size);
	}

	async cursor(): Promise<ScreenPoint> {
		if (this.options.input.cursor) {
			try {
				return await this.options.input.cursor();
			} catch {
				// Fall back to Electron's own idea of it.
			}
		}
		return this.options.displays.getCursorScreenPoint();
	}

	async screenshot(
		monitor: Monitor,
		options: { scale?: number; format?: "png" | "jpeg"; quality?: number } = {},
	): Promise<Buffer> {
		const { scale = monitor.imageScale, format = "png", quality = 70 } = options;
		const size = {
			width: Math.max(1, Math.round(monitor.width * scale)),
			height: Math.max(1, Math.round(monitor.height * scale)),
		};
		const screens = await this.options.captureScreens(size);
		const displays = this.options.displays.getAllDisplays();
		// Linux leaves display_id empty, so fall back to the display's position in the list.
		const screen =
			screens.find((entry) => entry.displayId === String(monitor.id)) ??
			(screens.length === displays.length
				? screens[displays.findIndex((display) => display.id === monitor.id)]
				: screens.length === 1
					? screens[0]
					: undefined);
		if (!screen) throw new Error(`Could not capture ${monitor.name}`);
		return format === "jpeg" ? screen.toJPEG(quality) : screen.toPNG();
	}

	async moveTo(target: ScreenPoint) {
		const screens = this.options.displays.getAllDisplays().map(({ bounds }) => bounds);
		const path = glidePath(await this.cursor(), target, screens);
		await this.options.input.glide(path, GLIDE_FRAME_MS);
	}

	async click(button: MouseButton, count: number) {
		await this.options.input.button(button, "click", count);
	}

	async drag(from: ScreenPoint, to: ScreenPoint) {
		await this.moveTo(from);
		await this.options.input.button("left", "down");
		try {
			await sleep(80);
			await this.options.input.glide(dragPath(from, to), GLIDE_FRAME_MS);
			await sleep(80);
		} finally {
			await this.options.input.button("left", "up");
		}
	}

	async scroll(dx: number, dy: number) {
		await turnWheel(dx, dy, (x, y) => this.options.input.scroll(x, y), sleep);
	}

	async typeText(text: string) {
		await this.options.input.type(text);
	}

	async pressKeys(chord: string) {
		await this.options.input.keys(parseChord(chord));
	}

	close() {
		this.options.input.close?.();
	}

	async focusWindow(address: string) {
		const window = (await this.windows()).find((entry) => entry.address === address);
		if (!window) throw new Error(`No open window has address ${address}`);
		await this.options.input.focus(window);
	}
}
