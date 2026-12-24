// One way to write key chords for every desktop: "ctrl+shift+t", "enter",
// "super+1", "cmd+space". Each input driver turns the parsed chord into its
// own key names.

export type Modifier = "ctrl" | "shift" | "alt" | "super";

export type Chord = { modifiers: Modifier[]; key: string };

const MODIFIER_NAMES: Record<string, Modifier> = {
	ctrl: "ctrl",
	control: "ctrl",
	shift: "shift",
	alt: "alt",
	option: "alt",
	opt: "alt",
	super: "super",
	meta: "super",
	cmd: "super",
	command: "super",
	win: "super",
	logo: "super",
};

/** Named keys, normalized. Single characters stay as they are. */
const KEY_NAMES: Record<string, string> = {
	enter: "enter",
	return: "enter",
	esc: "escape",
	escape: "escape",
	tab: "tab",
	backspace: "backspace",
	delete: "delete",
	del: "delete",
	insert: "insert",
	space: "space",
	up: "up",
	down: "down",
	left: "left",
	right: "right",
	home: "home",
	end: "end",
	pageup: "pageup",
	page_up: "pageup",
	pagedown: "pagedown",
	page_down: "pagedown",
	capslock: "capslock",
	print: "print",
};

/** XKB keysym names for punctuation, which wtype and xdotool need spelled out. */
export const PUNCTUATION_KEYSYMS: Record<string, string> = {
	"+": "plus",
	"-": "minus",
	"=": "equal",
	",": "comma",
	".": "period",
	"/": "slash",
	";": "semicolon",
	"'": "apostrophe",
	"[": "bracketleft",
	"]": "bracketright",
	"\\": "backslash",
	"`": "grave",
};

/** The parts of a chord. "+" also separates them, so "+" and "ctrl++" end in the plus key. */
export function splitChord(chord: string): string[] {
	const parts = chord
		.split("+")
		.map((part) => part.trim())
		.filter(Boolean);
	if (/(^|\+)\s*\+$/.test(chord.trim())) parts.push("+");
	if (parts.length === 0) throw new Error("Empty key chord");
	return parts;
}

export function parseChord(chord: string): Chord {
	const parts = splitChord(chord);
	const raw = parts[parts.length - 1];
	const modifiers = parts.slice(0, -1).map((part) => {
		const modifier = MODIFIER_NAMES[part.toLowerCase()];
		if (!modifier) throw new Error(`Unknown modifier "${part}" in "${chord}"`);
		return modifier;
	});
	const lower = raw.toLowerCase();
	const key =
		KEY_NAMES[lower] ??
		(/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)
			? lower
			: [...raw].length === 1
				? raw.toLowerCase()
				: null);
	if (!key) throw new Error(`Unknown key "${raw}" in "${chord}"`);
	return { modifiers: [...new Set(modifiers)], key };
}
