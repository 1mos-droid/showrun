import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { boxCenter, findText, parseTesseractTsv } from "./screenText";
import { createTextReader } from "./textReader";

// The real engine and data that ship with Showrun, without Tesseract installed.
const dialog = fs.readFileSync(path.join(__dirname, "fixtures", "save-dialog.png"));

describe("the built-in text reader", () => {
	const reader = createTextReader();
	afterAll(() => reader.close());

	it("reads a real dialog, also twice at once", async () => {
		const both = await Promise.all([reader.read(dialog), reader.read(dialog)]);
		expect(both[0]).toBe(both[1]);
		const lines = parseTesseractTsv(both[0]);
		const [save] = findText(lines, "Save");
		expect(save).toMatchObject({ whole: true });
		expect(boxCenter(save).x).toBeGreaterThan(380);
		expect(findText(lines, "Don't Save")[0]?.whole).toBe(true);
	});

	it("reads the prepared pictures too, and goes on after one it can't open", async () => {
		const blank = Buffer.concat([Buffer.from("P5\n64 32\n255\n"), Buffer.alloc(64 * 32, 255)]);
		expect(parseTesseractTsv(await reader.read(blank))).toEqual([]);
		await expect(reader.read(Buffer.from("not a picture"))).rejects.toThrow(
			"Reading text failed: the picture could not be opened",
		);
		expect(parseTesseractTsv(await reader.read(blank))).toEqual([]);
	});

	it("starts again after it was idle, closed or too slow", async () => {
		const brief = createTextReader({ idleMs: 1 });
		await brief.read(dialog);
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(await brief.read(dialog)).toContain("Save");
		const waiting = brief.read(dialog);
		brief.close();
		await expect(waiting).rejects.toThrow("Reading text failed: it was closed");
		expect(await brief.read(dialog)).toContain("Save");
		brief.close();

		const slow = createTextReader({ timeoutMs: 1 });
		await expect(slow.read(dialog)).rejects.toThrow("Reading text failed: it took too long");
	});
});
