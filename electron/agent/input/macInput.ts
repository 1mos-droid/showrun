import type { Chord } from "../../../src/shared/keyChord";
import type { ScreenPoint } from "../../ipc/cursor/linuxWaylandPointer";
import type { InputDriver } from "../electronDesktop";
import { typeLetters } from "../handPace";
import type { MouseButton } from "../hyprlandDesktop";
import { keepLineHelper, type LineHelper } from "./lineHelper";

// macOS, through a small helper of our own (electron/native/InputHelper.swift).
// It needs one permission, Accessibility, which macOS asks for once (System
// Settings > Privacy & Security > Accessibility). Points are in display points,
// the same coordinates Electron uses on macOS.

/** macOS virtual key codes for the keys that type no character. */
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
	f13: 105,
	f14: 107,
	f15: 113,
	f16: 106,
	f17: 64,
	f18: 79,
	f19: 80,
	f20: 90,
};

/** The helper's "keys" command. It finds a character's key on the current keyboard layout. */
export function macKeysCommand(chord: Chord): string {
	const modifiers = chord.modifiers.join(",") || "-";
	const code = KEY_CODES[chord.key];
	if (code !== undefined) return `keys ${modifiers} code:${code}`;
	if ([...chord.key].length === 1) return `keys ${modifiers} char:${chord.key}`;
	throw new Error(`macOS cannot press "${chord.key}"`);
}

export function macMoveCommand(points: ScreenPoint[], frameMs: number): string {
	const path = points.map((point) => `${Math.round(point.x)},${Math.round(point.y)}`);
	return `move ${frameMs} ${path.join(" ")}`;
}

/** "window:<number>:0" from the source list. */
export function macWindowNumber(address: string): string {
	const match = address.match(/^window:(\d+):/);
	if (!match) throw new Error(`Bad window address "${address}"`);
	return match[1];
}

export function createMacInput(
	start: () => LineHelper | Promise<LineHelper>,
	sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
): InputDriver {
	// A new helper sees a permission that was granted since the last one started.
	const helper = keepLineHelper(start, /stopped|did not start|Could not start|permission/);
	const button = (name: MouseButton, action: "click" | "down" | "up", count = 1) =>
		helper.send(`button ${name} ${action} ${count}`);
	return {
		glide: async (points, frameMs) => {
			if (points.length) await helper.send(macMoveCommand(points, frameMs));
		},
		button,
		scroll: (dx, dy) => helper.send(`scroll ${Math.round(dx)} ${Math.round(dy)}`),
		type: (text) =>
			typeLetters(
				text,
				(letters) => helper.send(`type ${Buffer.from(letters, "utf8").toString("base64")}`),
				sleep,
			),
		keys: async (chord) => helper.send(macKeysCommand(chord)),
		focus: async (window) => helper.send(`focus ${macWindowNumber(window.address)}`),
		close: () => helper.close(),
	};
}
