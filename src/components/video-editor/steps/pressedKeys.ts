import type { KeyboardEvent } from "react";

// Reads a shortcut that someone presses in a field, in the words that
// "Press keys" uses.

const NAMES: Record<string, string> = {
	" ": "space",
	Enter: "enter",
	Escape: "escape",
	Tab: "tab",
	Backspace: "backspace",
	Delete: "delete",
	Insert: "insert",
	ArrowUp: "up",
	ArrowDown: "down",
	ArrowLeft: "left",
	ArrowRight: "right",
	Home: "home",
	End: "end",
	PageUp: "pageup",
	PageDown: "pagedown",
};
/** These move the caret or change the text, so they are only taken with a modifier. */
const FOR_EDITING = new Set(["backspace", "delete", "left", "right", "home", "end", "tab"]);

type Pressed = Pick<
	KeyboardEvent,
	"key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"
> & { isAltGraph: boolean };

/** The shortcut, or null for a key that writes into the field. `isEmpty`: there is nothing in it. */
export function pressedKeys(event: Pressed, isEmpty: boolean, isMac: boolean): string | null {
	const { key, code, altKey, metaKey, shiftKey } = event;
	// Windows says that AltGr is Ctrl and Alt, but it only writes signs like @.
	if (event.isAltGraph) return null;
	const hasModifier = event.ctrlKey || altKey || metaKey;
	// With Alt or Shift a key writes something else than its name.
	const plain = /^(?:Key|Digit)(\w)$/.exec(code)?.[1].toLowerCase();
	const isLetter = /^[a-z0-9]$/i.test(key);
	const name =
		NAMES[key] ??
		(/^F\d{1,2}$/.test(key) ? key.toLowerCase() : undefined) ??
		([...key].length !== 1
			? undefined
			: !isLetter && (altKey || shiftKey) && plain
				? plain
				: key.toLowerCase());
	if (!name) return null;
	if (!hasModifier) {
		const isNamed = key.length > 1;
		if (!isNamed || !isEmpty || FOR_EDITING.has(name)) return null;
	}
	return [
		...(event.ctrlKey ? ["ctrl"] : []),
		...(metaKey ? [isMac ? "cmd" : "super"] : []),
		...(altKey ? ["alt"] : []),
		...(shiftKey ? ["shift"] : []),
		name,
	].join("+");
}
