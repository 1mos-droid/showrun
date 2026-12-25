import { describe, expect, it } from "vitest";
import { CODE_COLUMNS, CODE_ROWS, readTimeCode, writeTimeCode } from "./timeCode";

const shown = (timeMs: number, white = 235, black = 20) =>
	writeTimeCode(timeMs).map((isWhite) => (isWhite ? white : black));

describe("the time code", () => {
	it("fills its grid", () => {
		expect(writeTimeCode(0)).toHaveLength(CODE_COLUMNS * CODE_ROWS);
	});

	it("tells how old a picture is", () => {
		const now = 1_766_650_000_123;
		for (const age of [0, 1, 37, 150, 4096, 60_000])
			expect(readTimeCode(shown(now - age), now)).toBe(age);
	});

	it("goes on when its time starts again", () => {
		const start = 2 ** 20 * 1_684_000;
		expect(readTimeCode(shown(start - 30), start + 12)).toBe(42);
	});

	it("can be read when the picture is darker", () => {
		expect(readTimeCode(shown(5000, 140, 60), 5100)).toBe(100);
	});

	it("says nothing about a picture that it can't read", () => {
		expect(readTimeCode(new Array(24).fill(30), 5000)).toBeNull();
		const wrong = shown(5000);
		wrong[3] = wrong[3] > 100 ? 20 : 235;
		expect(readTimeCode(wrong, 5100)).toBeNull();
	});
});
