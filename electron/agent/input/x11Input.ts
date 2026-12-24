import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { type Chord, PUNCTUATION_KEYSYMS } from "../../../src/shared/keyChord";
import type { ScreenPoint } from "../../ipc/cursor/linuxWaylandPointer";
import type { InputDriver } from "../electronDesktop";
import { letterMs } from "../handPace";
import type { MouseButton } from "../hyprlandDesktop";
import { createX11Letters } from "./x11Letters";

// Linux on X11, through xdotool. A whole glide is one xdotool run, chaining
// moves and short sleeps, so the cursor moves smoothly without a process per
// frame.

const run = promisify(execFile);
const TIMEOUT_MS = 10_000;

const BUTTONS: Record<MouseButton, string> = { left: "1", middle: "2", right: "3" };

const KEYSYMS: Record<string, string> = {
	enter: "Return",
	escape: "Escape",
	tab: "Tab",
	backspace: "BackSpace",
	delete: "Delete",
	insert: "Insert",
	space: "space",
	up: "Up",
	down: "Down",
	left: "Left",
	right: "Right",
	home: "Home",
	end: "End",
	pageup: "Prior",
	pagedown: "Next",
	capslock: "Caps_Lock",
	print: "Print",
	...PUNCTUATION_KEYSYMS,
};

const MODIFIERS = { ctrl: "ctrl", shift: "shift", alt: "alt", super: "super" } as const;

export function xdotoolKey(chord: Chord): string {
	const key =
		KEYSYMS[chord.key] ?? (/^f\d+$/.test(chord.key) ? chord.key.toUpperCase() : chord.key);
	if (!/^[A-Za-z0-9_]+$/.test(key)) throw new Error(`xdotool cannot press "${chord.key}"`);
	return [...chord.modifiers.map((modifier) => MODIFIERS[modifier]), key].join("+");
}

export function xdotoolGlideArgs(points: ScreenPoint[], frameMs: number): string[] {
	const args: string[] = [];
	points.forEach((point, index) => {
		if (index > 0) args.push("sleep", (frameMs / 1000).toFixed(3));
		args.push("mousemove", "--", String(Math.round(point.x)), String(Math.round(point.y)));
	});
	return args;
}

/** xdotool's scroll buttons: 4 up, 5 down, 6 left, 7 right. */
export function xdotoolScrollArgs(dx: number, dy: number): string[] {
	const args: string[] = [];
	if (dy) args.push("click", "--repeat", String(Math.abs(dy)), dy > 0 ? "5" : "4");
	if (dx) args.push("click", "--repeat", String(Math.abs(dx)), dx > 0 ? "7" : "6");
	return args;
}

/** Accented capitals of Western European languages. */
const ACCENTED_CAPITAL = /([\u00c0-\u00d6\u00d8-\u00de])/;

function xdotoolTypeArgs(text: string, pace = letterMs(text)): string[] {
	// xdotool waits only half as long as it is told.
	return ["type", "--delay", String(pace * 2), "--", text];
}

/**
 * The xdotool runs that type a text. X hands apps an accented capital in lower case
 * unless Shift is down, so those are pressed with Shift, between the runs of text.
 */
export function xdotoolTypeSteps(text: string): string[][] {
	const pace = letterMs(text);
	return text
		.split(ACCENTED_CAPITAL)
		.filter(Boolean)
		.map((part) =>
			ACCENTED_CAPITAL.test(part)
				? ["key", "--", `shift+U${part.charCodeAt(0).toString(16).padStart(4, "0")}`]
				: xdotoolTypeArgs(part, pace),
		);
}

/** "window:<xid>:0" from the source list. */
export function x11WindowId(address: string): string {
	const match = address.match(/^window:(\d+):/);
	if (!match) throw new Error(`Bad window address "${address}"`);
	return match[1];
}

/** Reads `xdotool getmouselocation --shell`. */
export function parseMouseLocation(output: string): ScreenPoint {
	const x = output.match(/^X=(-?\d+)/m);
	const y = output.match(/^Y=(-?\d+)/m);
	if (!x || !y) throw new Error("xdotool did not report the pointer");
	return { x: Number(x[1]), y: Number(y[1]) };
}

/**
 * xdotool reads the text to type in the session's locale. Without a UTF-8 one, as in
 * a container or on a build server, it refuses accents, other scripts and emoji.
 */
export function xdotoolEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || "";
	return /utf-?8/i.test(locale) ? env : { ...env, LC_ALL: "C.UTF-8" };
}

export function createX11Input(options: {
	/** Display coordinates (DIP) to X11 pixels. */
	toNative(point: ScreenPoint): ScreenPoint;
	/** X11 pixels back to display coordinates. */
	fromNative?(point: ScreenPoint): ScreenPoint;
	exec?: (args: string[]) => Promise<unknown>;
	typeLetters?: ReturnType<typeof createX11Letters>;
}): InputDriver {
	const runXdotool =
		options.exec ??
		(async (args: string[]) => {
			try {
				// Typing waits between keys, so long text needs longer.
				const [command, , delayMs, , text = ""] = args;
				const typingMs = command === "type" ? text.length * Number(delayMs) : 0;
				const { stdout } = await run("xdotool", args, {
					timeout: TIMEOUT_MS + typingMs * 3,
					env: xdotoolEnv(),
				});
				return stdout;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT")
					throw new Error("xdotool is not installed");
				const stderr = String((error as { stderr?: unknown }).stderr ?? "").trim();
				throw new Error(`xdotool failed${stderr ? `: ${stderr}` : ""}`);
			}
		});
	const xdotool = async (args: string[]): Promise<void> => {
		await runXdotool(args);
	};
	const typeLetters = options.typeLetters ?? createX11Letters();
	return {
		glide: async (points, frameMs) => {
			if (points.length)
				await xdotool(xdotoolGlideArgs(points.map(options.toNative), frameMs));
		},
		button: async (button, action, count = 1) => {
			if (action === "click")
				await xdotool([
					"click",
					"--repeat",
					String(count),
					"--delay",
					"60",
					BUTTONS[button],
				]);
			else await xdotool([action === "down" ? "mousedown" : "mouseup", BUTTONS[button]]);
		},
		scroll: async (dx, dy) => {
			const args = xdotoolScrollArgs(dx, dy);
			if (args.length) await xdotool(args);
		},
		type: async (text) => {
			const hasKeys = await typeLetters(text, (part) => xdotool(xdotoolTypeArgs(part)));
			if (hasKeys) return;
			for (const args of xdotoolTypeSteps(text)) await xdotool(args);
		},
		keys: (chord) => xdotool(["key", "--", xdotoolKey(chord)]),
		cursor: async () => {
			const point = parseMouseLocation(
				String(await runXdotool(["getmouselocation", "--shell"])),
			);
			return options.fromNative ? options.fromNative(point) : point;
		},
		focus: (window) => xdotool(["windowactivate", "--sync", x11WindowId(window.address)]),
		resize: (address, { width, height }) => {
			const [from, to] = [
				{ x: 0, y: 0 },
				{ x: width, y: height },
			].map(options.toNative);
			const size = [to.x - from.x, to.y - from.y].map((side) => String(Math.round(side)));
			return xdotool(["windowsize", x11WindowId(address), ...size]);
		},
	};
}
