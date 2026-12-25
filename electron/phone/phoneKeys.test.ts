import { describe, expect, it } from "vitest";
import { parseChord } from "../../src/shared/keyChord";
import { keyEvents } from "./phoneKeys";

describe("keyEvents", () => {
	it("presses enter with its text, so forms and new lines see it", () => {
		expect(keyEvents(parseChord("enter"))).toEqual([
			{
				type: "keyDown",
				key: "Enter",
				code: "Enter",
				windowsVirtualKeyCode: 13,
				modifiers: 0,
				text: "\r",
			},
			{ type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 0 },
		]);
	});

	it("holds modifiers around a shortcut, which puts no letter in a field", () => {
		const events = keyEvents(parseChord("ctrl+a"));
		expect(events.map(({ type, key, modifiers }) => [type, key, modifiers])).toEqual([
			["rawKeyDown", "Control", 2],
			["rawKeyDown", "a", 2],
			["keyUp", "a", 2],
			["keyUp", "Control", 0],
		]);
		expect(events.some((event) => event.text)).toBe(false);
	});

	it("types a capital with shift, and names arrows and function keys", () => {
		const shifted = keyEvents(parseChord("shift+a"));
		expect(shifted[1]).toMatchObject({ type: "keyDown", key: "A", code: "KeyA", text: "A" });
		expect(keyEvents(parseChord("down"))[0]).toMatchObject({
			type: "rawKeyDown",
			key: "ArrowDown",
			windowsVirtualKeyCode: 40,
		});
		expect(keyEvents(parseChord("f5"))[0]).toMatchObject({
			key: "F5",
			windowsVirtualKeyCode: 116,
		});
	});
});
