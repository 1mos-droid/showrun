import { describe, expect, it } from "vitest";
import { parseChord } from "./keyChord";

describe("parseChord", () => {
	it("reads modifiers in any spelling", () => {
		expect(parseChord("ctrl+s")).toEqual({ modifiers: ["ctrl"], key: "s" });
		expect(parseChord("Control+Shift+T")).toEqual({ modifiers: ["ctrl", "shift"], key: "t" });
		expect(parseChord("cmd+option+esc")).toEqual({
			modifiers: ["super", "alt"],
			key: "escape",
		});
		expect(parseChord("win+e").modifiers).toEqual(["super"]);
	});

	it("names special keys one way", () => {
		expect(parseChord("Return").key).toBe("enter");
		expect(parseChord("del").key).toBe("delete");
		expect(parseChord("Page_Down").key).toBe("pagedown");
		expect(parseChord("F12").key).toBe("f12");
		expect(parseChord("ctrl++")).toEqual({ modifiers: ["ctrl"], key: "+" });
		expect(parseChord("+")).toEqual({ modifiers: [], key: "+" });
	});

	it("refuses what it can't press", () => {
		expect(() => parseChord("")).toThrow();
		expect(() => parseChord("ctrl+")).toThrow();
		expect(() => parseChord("ctrl+banana")).toThrow();
	});
});
