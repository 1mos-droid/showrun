import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	boxCenter,
	describeLines,
	findText,
	parseTesseractTsv,
	runTesseract,
	scaleBox,
	tesseractCommand,
	tesseractInstallHint,
} from "./screenText";

// Real `tesseract --psm 11 tsv` output for fixtures/save-dialog.png: a menu
// bar, a question and the buttons Cancel, Don't Save and Save.
const fixtures = path.join(__dirname, "fixtures");
const tsv = fs.readFileSync(path.join(fixtures, "tesseract-save-dialog.tsv"), "utf8");
const lines = parseTesseractTsv(tsv);

const hasTesseract = (() => {
	try {
		execFileSync("tesseract", ["--version"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
})();

describe("reading Tesseract's output", () => {
	it("groups words into lines, top to bottom", () => {
		expect(lines.map((line) => line.text)).toEqual([
			"File Edit View Help",
			"Save changes to Untitled document?",
			"Cancel",
			"Don't Save",
			"Save",
		]);
		expect(lines[2]).toMatchObject({ x: 181, y: 158, width: 42, height: 11 });
	});

	it("drops words Tesseract is unsure of", () => {
		const noisy = `${tsv.trimEnd()}\n5\t1\t9\t1\t1\t1\t5\t5\t9\t9\t12.5\t~@\n`;
		expect(parseTesseractTsv(noisy).map((line) => line.text)).not.toContain("~@");
	});

	it("lists each line with the point to click", () => {
		expect(describeLines(lines).split("\n")[2]).toBe("(202, 164) Cancel");
		expect(describeLines(lines, 2)).toContain("3 more lines not shown");
	});
});

describe("finding a label", () => {
	it("prefers the button that says exactly that over the same word in a sentence", () => {
		const [best, second, third] = findText(lines, "save");
		expect(best).toMatchObject({ text: "Save", whole: true, x: 381 });
		// Then the word inside longer lines, top to bottom.
		expect(second).toMatchObject({ text: "Save", whole: false, y: 63 });
		expect(third).toMatchObject({ text: "Save", whole: false, x: 310 });
	});

	it("matches several words, ignoring case and punctuation", () => {
		expect(findText(lines, "dont save")[0]).toMatchObject({ x: 271, width: 69, whole: true });
		expect(findText(lines, "UNTITLED DOCUMENT")[0]).toMatchObject({ x: 154, exact: true });
		expect(findText(lines, "edit")[0]).toMatchObject({ x: 47 });
	});

	it("finds a label whose space was not read, and the other way round", () => {
		const row = (...words: string[]) => [
			{
				...{ x: 0, y: 0, width: 90, height: 10, confidence: 90, text: words.join(" ") },
				words: words.map((text, i) => ({ x: i * 40, y: 0, width: 30, height: 10, text })),
			},
		];
		expect(findText(row("Signin", "now"), "Sign in")[0]).toMatchObject({
			...{ text: "Signin", exact: true, width: 30 },
		});
		expect(findText(row("Sign", "in"), "Signin")[0]).toMatchObject({ whole: true, width: 70 });
		// But not a word that only appears across two others.
		expect(findText(row("not", "in"), "tin")).toEqual([]);
	});

	it("falls back to a line that contains the text, and finds nothing when absent", () => {
		expect(findText(lines, "untitl")[0]).toMatchObject({ exact: false });
		expect(findText(lines, "Quit")).toEqual([]);
		expect(findText(lines, "  ")).toEqual([]);
	});

	it("scales boxes into screenshot pixels", () => {
		expect(boxCenter(scaleBox(lines[2], 0.5))).toEqual({ x: 102, y: 82 });
	});
});

describe.skipIf(!hasTesseract)("with Tesseract installed", () => {
	it("reads the real dialog and finds its Save button", async () => {
		const image = fs.readFileSync(path.join(fixtures, "save-dialog.png"));
		const found = findText(parseTesseractTsv(await runTesseract(image)), "Save");
		expect(found[0]).toMatchObject({ whole: true });
		expect(boxCenter(found[0]).x).toBeGreaterThan(380);
	});
});

describe("without a working Tesseract", () => {
	const image = fs.readFileSync(path.join(fixtures, "save-dialog.png"));
	afterEach(() => vi.unstubAllEnvs());

	it("reads English with the copy that comes with Showrun", async () => {
		vi.stubEnv("PATH", "");
		const found = findText(parseTesseractTsv(await runTesseract(image)), "Save");
		expect(found[0]).toMatchObject({ whole: true });
	});

	it("says what another language needs", async () => {
		vi.stubEnv("PATH", "");
		vi.stubEnv("SHOWRUN_OCR_LANG", "deu");
		await expect(runTesseract(image)).rejects.toThrow(
			'Tesseract could not read text in "deu": it is not installed. Install it',
		);
	});
});

describe("finding Tesseract", () => {
	it("looks where Homebrew and the Windows installer put it, since apps don't get the shell's PATH", () => {
		expect(
			tesseractCommand("darwin", {}, (file) => file === "/opt/homebrew/bin/tesseract"),
		).toBe("/opt/homebrew/bin/tesseract");
		expect(
			tesseractCommand("win32", { ProgramFiles: "C:\\Program Files" }, (file) =>
				file.includes("Tesseract-OCR"),
			),
		).toMatch(/Tesseract-OCR.tesseract\.exe$/);
		expect(tesseractCommand("linux", {}, () => true)).toBe("tesseract");
		expect(tesseractCommand("darwin", {}, () => false)).toBe("tesseract");
	});

	it("says how to install it on each system", () => {
		expect(tesseractInstallHint("darwin")).toContain("brew install tesseract");
		expect(tesseractInstallHint("win32")).toContain("UB-Mannheim");
		expect(tesseractInstallHint("linux")).toContain("apt install tesseract-ocr");
	});
});
