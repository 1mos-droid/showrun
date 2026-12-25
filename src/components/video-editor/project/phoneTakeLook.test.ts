import { describe, expect, it } from "vitest";
import { calculateMp4ExportDimensions, calculateMp4SourceDimensions } from "../exportDimensions";
import { phoneTakeLook } from "./phoneTakeLook";

// A phone take is 1170 × 2532: the notched phone's 390 × 844 points at 3.
const take = { width: 1170, height: 2532 };
const exported = (ratio: "9:16" | "16:9") => {
	const source = calculateMp4SourceDimensions(take.width, take.height, ratio);
	return calculateMp4ExportDimensions(source.width, source.height, "medium", null, ratio);
};

describe("phoneTakeLook", () => {
	it("opens a phone take upright, with the Touch pointer showing", () => {
		expect(phoneTakeLook()).toEqual({
			cursorStyle: "dot",
			showCursor: true,
			aspectRatio: "9:16",
		});
	});

	it("exports a phone take at exactly 1080 × 1920 upright, and 1920 × 1080 wide", () => {
		expect(exported(phoneTakeLook().aspectRatio as "9:16")).toEqual({
			width: 1080,
			height: 1920,
		});
		expect(exported("16:9")).toEqual({ width: 1920, height: 1080 });
	});
});
