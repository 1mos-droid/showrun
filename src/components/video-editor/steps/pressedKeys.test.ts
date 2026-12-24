import { describe, expect, it } from "vitest";
import { parseChord } from "../../../shared/keyChord";
import { formatClock } from "./clock";
import { pressedKeys } from "./pressedKeys";

type Held = "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "isAltGraph";
const press = (key: string, code: string, held: Held[] = [], isEmpty = false, isMac = false) =>
	pressedKeys(
		{
			key,
			code,
			ctrlKey: held.includes("ctrlKey"),
			altKey: held.includes("altKey"),
			shiftKey: held.includes("shiftKey"),
			metaKey: held.includes("metaKey"),
			isAltGraph: held.includes("isAltGraph"),
		},
		isEmpty,
		isMac,
	);

describe("a shortcut pressed in the field", () => {
	it("is written the way that Showrun presses it", () => {
		const chords = [
			press("s", "KeyS", ["ctrlKey"]),
			press("N", "KeyN", ["ctrlKey", "shiftKey"]),
			press("k", "KeyK", ["metaKey"], false, true),
			press("k", "KeyK", ["metaKey"]),
			press("F5", "F5", ["shiftKey", "ctrlKey"]),
			press("ArrowLeft", "ArrowLeft", ["altKey"]),
			press(" ", "Space", ["ctrlKey"]),
		];
		expect(chords).toEqual([
			"ctrl+s",
			"ctrl+shift+n",
			"cmd+k",
			"super+k",
			"ctrl+shift+f5",
			"alt+left",
			"ctrl+space",
		]);
		for (const chord of chords) expect(() => parseChord(chord ?? "")).not.toThrow();
	});

	it("is known by its key where the letter comes out differently", () => {
		// Option+C on a Mac writes a ç, and Shift+1 an exclamation mark.
		expect(press("ç", "KeyC", ["altKey"], false, true)).toBe("alt+c");
		expect(press("!", "Digit1", ["ctrlKey", "shiftKey"])).toBe("ctrl+shift+1");
	});

	it("leaves the keys alone that write into the field", () => {
		expect(press("s", "KeyS", [], true)).toBeNull();
		expect(press("S", "KeyS", ["shiftKey"], true)).toBeNull();
		expect(press("Backspace", "Backspace", [], true)).toBeNull();
		expect(press("Tab", "Tab", [], true)).toBeNull();
		// On many keyboards AltGr writes an @.
		expect(press("@", "KeyQ", ["ctrlKey", "altKey", "isAltGraph"])).toBeNull();
		expect(press("Control", "ControlLeft", ["ctrlKey"])).toBeNull();
	});

	it("takes keys like Enter while the field is empty", () => {
		expect(press("Enter", "Enter", [], true)).toBe("enter");
		expect(press("Escape", "Escape", [], true)).toBe("escape");
		expect(press("F2", "F2", [], true)).toBe("f2");
		expect(press("ArrowDown", "ArrowDown", ["shiftKey"], true)).toBe("shift+down");
		expect(press("Enter", "Enter")).toBeNull();
	});
});

it("writes moments like a player does", () => {
	expect([0, 999, 1000, 65_400, 600_000, -5].map(formatClock)).toEqual([
		"0:00",
		"0:00",
		"0:01",
		"1:05",
		"10:00",
		"0:00",
	]);
});
