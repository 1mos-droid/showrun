import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ScreenPoint } from "../../ipc/cursor/linuxWaylandPointer";
import type { InputDriver } from "../electronDesktop";
import type { MouseButton } from "../hyprlandDesktop";
import type { Chord } from "../keyChord";

// macOS, through its own event system from JavaScript for Automation:
// Quartz events for the pointer and System Events for keys and text.
// Nothing needs installing, but macOS asks once for Accessibility permission
// (System Settings > Privacy & Security > Accessibility). Points are in
// display points, the same coordinates Electron uses on macOS.

const run = promisify(execFile);
const TIMEOUT_MS = 15_000;

/** Quartz mouse event types: down, up and dragged, per button. */
const MOUSE_EVENTS: Record<
	MouseButton,
	{ down: number; up: number; drag: number; button: number }
> = {
	left: { down: 1, up: 2, drag: 6, button: 0 },
	right: { down: 3, up: 4, drag: 7, button: 1 },
	middle: { down: 25, up: 26, drag: 27, button: 2 },
};

/** macOS virtual key codes (US layout positions) for keys System Events cannot type by name. */
const KEY_CODES: Record<string, number> = {
	enter: 36,
	tab: 48,
	space: 49,
	backspace: 51,
	escape: 53,
	delete: 117,
	home: 115,
	end: 119,
	pageup: 116,
	pagedown: 121,
	left: 123,
	right: 124,
	down: 125,
	up: 126,
	f1: 122,
	f2: 120,
	f3: 99,
	f4: 118,
	f5: 96,
	f6: 97,
	f7: 98,
	f8: 100,
	f9: 101,
	f10: 109,
	f11: 103,
	f12: 111,
};

const MODIFIERS = {
	ctrl: "control down",
	shift: "shift down",
	alt: "option down",
	super: "command down",
} as const;

const PRELUDE = `ObjC.import("CoreGraphics");
const post = (type, x, y, button, clicks) => {
	const event = $.CGEventCreateMouseEvent(null, type, $.CGPointMake(x, y), button);
	if (clicks) $.CGEventSetIntegerValueField(event, 1, clicks);
	$.CGEventPost(0, event);
};
const here = () => { const p = $.CGEventGetLocation($.CGEventCreate(null)); return [p.x, p.y]; };
`;

export function macGlideScript(points: ScreenPoint[], frameMs: number, dragging?: MouseButton) {
	const type = dragging ? MOUSE_EVENTS[dragging].drag : 5;
	const button = dragging ? MOUSE_EVENTS[dragging].button : 0;
	const path = JSON.stringify(points.map((point) => [Math.round(point.x), Math.round(point.y)]));
	return `${PRELUDE}for (const [x, y] of ${path}) { post(${type}, x, y, ${button}, 0); delay(${frameMs / 1000}); }`;
}

export function macButtonScript(button: MouseButton, action: "click" | "down" | "up", count = 1) {
	const { down, up, button: index } = MOUSE_EVENTS[button];
	if (action !== "click") {
		return `${PRELUDE}const [x, y] = here(); post(${action === "down" ? down : up}, x, y, ${index}, 1);`;
	}
	// Each click of a double click carries its click count, as macOS expects.
	return `${PRELUDE}const [x, y] = here(); for (let n = 1; n <= ${count}; n++) { post(${down}, x, y, ${index}, n); post(${up}, x, y, ${index}, n); if (n < ${count}) delay(0.06); }`;
}

export function macScrollScript(dx: number, dy: number) {
	// Quartz counts up and left as positive. Scripts can't call the variadic
	// CGEventCreateScrollWheelEvent, so make a plain event, turn it into a
	// scroll-wheel event (type 22) and set its line deltas: field 11 is the
	// vertical axis, 12 the horizontal one.
	return `${PRELUDE}const event = $.CGEventCreate(null); $.CGEventSetType(event, 22); $.CGEventSetIntegerValueField(event, 11, ${-Math.round(dy)}); $.CGEventSetIntegerValueField(event, 12, ${-Math.round(dx)}); $.CGEventPost(0, event);`;
}

/**
 * Types text. System Events' keystroke skips line breaks and tabs, so those
 * are pressed as the Return (36) and Tab (48) keys between the runs of text.
 */
export function macTypeScript(text: string) {
	const steps: string[] = [];
	for (const part of text.replace(/\r\n?/g, "\n").split(/([\n\t])/)) {
		if (part === "\n") steps.push("events.keyCode(36);");
		else if (part === "\t") steps.push("events.keyCode(48);");
		else if (part) steps.push(`events.keystroke(${JSON.stringify(part)});`);
	}
	return `const events = Application("System Events"); ${steps.join(" ")}`;
}

export function macKeysScript(chord: Chord) {
	const using = JSON.stringify(chord.modifiers.map((modifier) => MODIFIERS[modifier]));
	const code = KEY_CODES[chord.key];
	if (code !== undefined)
		return `Application("System Events").keyCode(${code}, { using: ${using} });`;
	if ([...chord.key].length === 1)
		return `Application("System Events").keystroke(${JSON.stringify(chord.key)}, { using: ${using} });`;
	throw new Error(`macOS cannot press "${chord.key}"`);
}

export function macFocusScript(appName: string) {
	return `Application(${JSON.stringify(appName)}).activate();`;
}

export function createMacInput(options: {
	/** The app that owns a window, for bringing it forward. */
	appForWindow(address: string): Promise<string | null>;
	exec?: (script: string) => Promise<void>;
}): InputDriver {
	let held: MouseButton | null = null;
	const jxa =
		options.exec ??
		(async (script: string) => {
			try {
				await run("osascript", ["-l", "JavaScript", "-e", script], { timeout: TIMEOUT_MS });
			} catch (error) {
				const stderr = String((error as { stderr?: unknown }).stderr ?? "");
				if (/not allowed|assistive|1002|-25211/i.test(stderr))
					throw new Error(
						"macOS needs Accessibility permission for Showrun: System Settings > Privacy & Security > Accessibility.",
					);
				throw new Error(`osascript failed${stderr.trim() ? `: ${stderr.trim()}` : ""}`);
			}
		});
	return {
		// A move while a button is held is a drag to macOS.
		glide: (points, frameMs) => jxa(macGlideScript(points, frameMs, held ?? undefined)),
		button: async (button, action, count = 1) => {
			await jxa(macButtonScript(button, action, count));
			if (action === "down") held = button;
			if (action === "up") held = null;
		},
		scroll: (dx, dy) => jxa(macScrollScript(dx, dy)),
		type: (text) => jxa(macTypeScript(text)),
		keys: (chord) => jxa(macKeysScript(chord)),
		focus: async (window) => {
			const app = window.appClass || (await options.appForWindow(window.address));
			if (!app)
				throw new Error(`Could not tell which app owns ${window.title || window.address}`);
			await jxa(macFocusScript(app));
		},
	};
}
