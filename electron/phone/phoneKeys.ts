import type { Chord, Modifier } from "../../src/shared/keyChord";

// A key chord as the key events a phone's page receives through DevTools.
// Phones have few keys of their own; these are what a keyboard attached to
// one, or the on-screen keyboard's own keys, would send.

export type KeyEvent = {
	type: "keyDown" | "rawKeyDown" | "keyUp";
	key: string;
	code: string;
	windowsVirtualKeyCode: number;
	modifiers: number;
	text?: string;
};

const MODIFIER_BITS: Record<Modifier, number> = { alt: 1, ctrl: 2, super: 4, shift: 8 };

const MODIFIER_KEYS: Record<Modifier, Omit<KeyEvent, "type" | "modifiers">> = {
	alt: { key: "Alt", code: "AltLeft", windowsVirtualKeyCode: 18 },
	ctrl: { key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 },
	super: { key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91 },
	shift: { key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 },
};

/** Named keys as parseChord leaves them: the DOM's name, its code and Windows' number. */
const NAMED: Record<string, [string, string, number, string?]> = {
	enter: ["Enter", "Enter", 13, "\r"],
	escape: ["Escape", "Escape", 27],
	tab: ["Tab", "Tab", 9],
	backspace: ["Backspace", "Backspace", 8],
	delete: ["Delete", "Delete", 46],
	insert: ["Insert", "Insert", 45],
	space: [" ", "Space", 32, " "],
	up: ["ArrowUp", "ArrowUp", 38],
	down: ["ArrowDown", "ArrowDown", 40],
	left: ["ArrowLeft", "ArrowLeft", 37],
	right: ["ArrowRight", "ArrowRight", 39],
	home: ["Home", "Home", 36],
	end: ["End", "End", 35],
	pageup: ["PageUp", "PageUp", 33],
	pagedown: ["PageDown", "PageDown", 34],
	capslock: ["CapsLock", "CapsLock", 20],
	print: ["PrintScreen", "PrintScreen", 44],
};

/** Punctuation keys of a US keyboard: code and Windows' number. */
const PUNCTUATION: Record<string, [string, number]> = {
	"-": ["Minus", 189],
	"=": ["Equal", 187],
	"[": ["BracketLeft", 219],
	"]": ["BracketRight", 221],
	"\\": ["Backslash", 220],
	";": ["Semicolon", 186],
	"'": ["Quote", 222],
	",": ["Comma", 188],
	".": ["Period", 190],
	"/": ["Slash", 191],
	"`": ["Backquote", 192],
};

function keyOf(key: string, shift: boolean): Omit<KeyEvent, "type" | "modifiers"> {
	const named = NAMED[key];
	if (named) {
		const [name, code, number, text] = named;
		return { key: name, code, windowsVirtualKeyCode: number, ...(text ? { text } : {}) };
	}
	const f = /^f(\d+)$/.exec(key);
	if (f) return { key: `F${f[1]}`, code: `F${f[1]}`, windowsVirtualKeyCode: 111 + Number(f[1]) };
	if (/^[a-z]$/.test(key)) {
		const letter = shift ? key.toUpperCase() : key;
		return {
			key: letter,
			code: `Key${key.toUpperCase()}`,
			windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0),
			text: letter,
		};
	}
	if (/^[0-9]$/.test(key))
		return { key, code: `Digit${key}`, windowsVirtualKeyCode: key.charCodeAt(0), text: key };
	const [code, number] = PUNCTUATION[key] ?? ["", 0];
	return { key, code, windowsVirtualKeyCode: number, text: key };
}

/** The events for one chord: modifiers down, the key down and up, modifiers up. */
export function keyEvents({ modifiers, key }: Chord): KeyEvent[] {
	let held = 0;
	const events: KeyEvent[] = [];
	for (const modifier of modifiers) {
		held |= MODIFIER_BITS[modifier];
		events.push({ type: "rawKeyDown", ...MODIFIER_KEYS[modifier], modifiers: held });
	}
	const { text, ...pressed } = keyOf(key, modifiers.includes("shift"));
	// A chord with ctrl, alt or super is a shortcut and puts no letter in a field.
	const types = text && !modifiers.some((modifier) => modifier !== "shift");
	events.push(
		types
			? { type: "keyDown", ...pressed, modifiers: held, text }
			: { type: "rawKeyDown", ...pressed, modifiers: held },
	);
	events.push({ type: "keyUp", ...pressed, modifiers: held });
	for (const modifier of [...modifiers].reverse()) {
		held &= ~MODIFIER_BITS[modifier];
		events.push({ type: "keyUp", ...MODIFIER_KEYS[modifier], modifiers: held });
	}
	return events;
}
