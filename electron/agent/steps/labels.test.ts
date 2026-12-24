import { describe, expect, it } from "vitest";
import { type ScreenLine, splitLabels } from "../screenText";
import {
	findLabel,
	labelAt,
	neighbourOf,
	neighbourOfPoint,
	pointBeside,
	pointOnLabel,
} from "./labels";

/** A line of text 10 high, with words 7 per letter wide, 6 apart, from each [x, text]. */
function line(y: number, ...parts: Array<[number, string]>): ScreenLine {
	const words = parts.flatMap(([start, text]) => {
		let x = start;
		return text.split(" ").map((word) => {
			const box = { x, y, width: word.length * 7, height: 10, text: word };
			x += box.width + 6;
			return box;
		});
	});
	const last = words[words.length - 1];
	return {
		x: words[0].x,
		y,
		width: last.x + last.width - words[0].x,
		height: 10,
		text: words.map((word) => word.text).join(" "),
		confidence: 90,
		words,
	};
}

// Read as whole rows, the way Tesseract does.
const screen = splitLabels([
	line(20, [300, "Import"], [400, "New project"]),
	line(100, [20, "Kitchen plan"], [400, "Open"]),
	line(140, [20, "Garden"], [400, "Open"]),
	line(180, [20, "Trip to Lisbon"], [400, "Open"]),
	line(260, [20, "Delete this project and everything in it"]),
]);

describe("labels", () => {
	it("splits a row into what is written on each button", () => {
		expect(screen.map(({ text }) => text)).toEqual([
			"Import",
			"New project",
			"Kitchen plan",
			"Open",
			"Garden",
			"Open",
			"Trip to Lisbon",
			"Open",
			"Delete this project and everything in it",
		]);
		expect(screen[1]).toMatchObject({ x: 400, width: 76, height: 10 });
	});

	it("knows which label a click was on", () => {
		expect(labelAt(screen, { x: 430, y: 25 })?.text).toBe("New project");
		// The edge of the button, beside its text.
		expect(labelAt(screen, { x: 388, y: 14 })?.text).toBe("New project");
		// An icon far from any text, and the empty space between two rows.
		expect(labelAt(screen, { x: 600, y: 25 })).toBeNull();
		expect(labelAt(screen, { x: 200, y: 120 })).toBeNull();
	});

	it("tells labels that say the same apart by the text beside them", () => {
		const open = screen.filter(({ text }) => text === "Open");
		expect(open.map((label) => neighbourOf(screen, label)?.text)).toEqual([
			"Kitchen plan",
			"Garden",
			"Trip to Lisbon",
		]);
		// Without anything on its row, the text above it.
		expect(neighbourOf(screen, screen[8])?.text).toBe("Trip to Lisbon");
		// The icon at the end of a row belongs to that row.
		expect(neighbourOfPoint(screen, { x: 600, y: 147 })?.text).toBe("Garden");
	});

	it("finds a label again after the page has changed", () => {
		// The rows moved down and "Garden" is where "Trip to Lisbon" was.
		const now = splitLabels([
			line(20, [40, "New project"], [200, "Imports"]),
			line(140, [20, "Bike repair"], [400, "Open"]),
			line(180, [20, "Garden"], [420, "Open"]),
			line(220, [20, "Trip to Lisbon"], [400, "Open"]),
			// The same name once more, elsewhere.
			line(300, [700, "Garden"]),
		]);
		expect(findLabel(now, { text: "New project" })).toMatchObject({ x: 40, y: 20 });
		const [, , , , garden, open] = screen;
		expect(findLabel(now, { text: "Open", near: garden, box: open })?.y).toBe(180);
		expect(findLabel(now, { text: "Open", box: open })?.y).toBe(140);
		// Another label, unless a letter more is all right.
		expect(findLabel(now, { text: "Import" })).toBeNull();
		expect(findLabel(now, { text: "Import", almost: true })?.text).toBe("Imports");
		expect(findLabel(now, { text: "!" })).toBeNull();
	});

	it("moves an icon with the text beside it", () => {
		const now = splitLabels([line(230, [60, "Garden"], [400, "Open"])]);
		const garden = screen[4];
		// Right beside it, and at the far end of its row.
		expect(pointBeside(now, { x: 10, y: 145 }, garden)).toEqual({ x: 50, y: 235 });
		expect(pointBeside(now, { x: 600, y: 146 }, garden)).toEqual({ x: 600, y: 236 });
		expect(pointBeside(now, { x: 600, y: 105 }, screen[2])).toBeNull();
	});

	it("never takes another number for almost the same", () => {
		const rooms = [line(20, [20, "Room 14"]), line(40, [20, "Room 15"])];
		expect(findLabel(rooms, { text: "Room 16", almost: true })).toBeNull();
	});

	it("finds words an agent clicked inside a longer line", () => {
		expect(findLabel(screen, { text: "this project" })).toMatchObject({ x: 68, y: 260 });
	});

	it("clicks the same spot on a label, or as far from it", () => {
		const box = { x: 100, y: 50, width: 80, height: 10 };
		const now = { x: 300, y: 90, width: 120, height: 10 };
		expect(pointOnLabel({ x: 140, y: 55 }, box, now)).toEqual({ x: 360, y: 95 });
		// The checkbox 20 to the left of it, and the button's edge below its text.
		expect(pointOnLabel({ x: 80, y: 63 }, box, now)).toEqual({ x: 280, y: 103 });
		expect(pointOnLabel({ x: 190, y: 45 }, box, now)).toEqual({ x: 430, y: 85 });
	});
});
