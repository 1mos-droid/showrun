import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// Reads the text on screen with Tesseract, so an agent can click a button by
// its label instead of guessing pixel coordinates, and so models without
// image input can still see what is on screen. Boxes come back in the
// pixels of the image that was read; callers scale them.

export type TextBox = { x: number; y: number; width: number; height: number };

export type ScreenLine = TextBox & {
	text: string;
	/** Tesseract's confidence, 0 to 100, averaged over the line's words. */
	confidence: number;
	words: Array<TextBox & { text: string }>;
};

/** Words Tesseract is less sure of than this are mostly noise from icons. */
const MIN_WORD_CONFIDENCE = 35;
const OCR_TIMEOUT_MS = 20_000;

/**
 * Groups Tesseract's TSV words (level 5) into lines. Columns: level page_num
 * block_num par_num line_num word_num left top width height conf text.
 */
export function parseTesseractTsv(tsv: string): ScreenLine[] {
	const lines = new Map<string, ScreenLine & { confidenceSum: number }>();
	for (const row of tsv.split("\n").slice(1)) {
		const cells = row.split("\t");
		if (cells.length < 12 || cells[0] !== "5") continue;
		const [, , block, paragraph, line] = cells;
		const [left, top, width, height, confidence] = cells.slice(6, 11).map(Number);
		const word = cells.slice(11).join("\t").trim();
		if (!word || ![left, top, width, height, confidence].every(Number.isFinite)) continue;
		if (confidence < MIN_WORD_CONFIDENCE) continue;
		const key = `${block}.${paragraph}.${line}`;
		const box = { x: left, y: top, width, height };
		const existing = lines.get(key);
		if (!existing) {
			lines.set(key, {
				...box,
				text: word,
				confidence,
				confidenceSum: confidence,
				words: [{ ...box, text: word }],
			});
			continue;
		}
		const right = Math.max(existing.x + existing.width, left + width);
		const bottom = Math.max(existing.y + existing.height, top + height);
		existing.x = Math.min(existing.x, left);
		existing.y = Math.min(existing.y, top);
		existing.width = right - existing.x;
		existing.height = bottom - existing.y;
		existing.text = `${existing.text} ${word}`;
		existing.words.push({ ...box, text: word });
		existing.confidenceSum += confidence;
		existing.confidence = existing.confidenceSum / existing.words.length;
	}
	return [...lines.values()]
		.map(({ confidenceSum: _, ...line }) => line)
		.sort((a, b) => a.y - b.y || a.x - b.x);
}

const normalize = (value: string) =>
	value
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		// "Don't" and "Dont" are the same label.
		.replace(/['\u2019]/g, "")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();

export type TextMatch = TextBox & {
	text: string;
	/** The query's words, whole, as a run of the line's words. */
	exact: boolean;
	/** The line is nothing but the query, as a button or menu label is. */
	whole: boolean;
	confidence: number;
};

const rank = (match: TextMatch) => (match.whole ? 0 : match.exact ? 1 : 2);

/**
 * Finds a label on screen, best match first: a line that is exactly the
 * query (a button), then the query's words inside a longer line, then a line
 * that merely contains it. Within each, top to bottom, left to right.
 */
export function findText(lines: ScreenLine[], query: string): TextMatch[] {
	const wanted = normalize(query);
	if (!wanted) return [];
	const matches: TextMatch[] = [];
	for (const line of lines) {
		const words = line.words.map((word) => normalize(word.text));
		let found = false;
		for (let start = 0; start < words.length; start++) {
			let end = start;
			let run = "";
			// Grow a run of whole words until it reaches the query's length.
			while (end < words.length && run.length < wanted.length) {
				run = [run, words[end]].filter(Boolean).join(" ");
				end++;
			}
			if (run !== wanted || !words[start]) continue;
			const picked = line.words.slice(start, end);
			const x = Math.min(...picked.map((word) => word.x));
			const y = Math.min(...picked.map((word) => word.y));
			const right = Math.max(...picked.map((word) => word.x + word.width));
			const bottom = Math.max(...picked.map((word) => word.y + word.height));
			matches.push({
				x,
				y,
				width: right - x,
				height: bottom - y,
				text: picked.map((word) => word.text).join(" "),
				exact: true,
				whole: picked.length === words.filter(Boolean).length,
				confidence: line.confidence,
			});
			found = true;
		}
		if (!found && normalize(line.text).includes(wanted)) {
			matches.push({
				x: line.x,
				y: line.y,
				width: line.width,
				height: line.height,
				text: line.text,
				exact: false,
				whole: false,
				confidence: line.confidence,
			});
		}
	}
	return matches.sort((a, b) => rank(a) - rank(b) || a.y - b.y || a.x - b.x);
}

export function boxCenter(box: TextBox) {
	return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

export function scaleBox<T extends TextBox>(box: T, factor: number): T {
	return {
		...box,
		x: Math.round(box.x * factor),
		y: Math.round(box.y * factor),
		width: Math.round(box.width * factor),
		height: Math.round(box.height * factor),
	};
}

/** One line per text line, with the point to click, for models that read text. */
export function describeLines(lines: ScreenLine[], limit = 150): string {
	const shown = lines.slice(0, limit).map((line) => {
		const center = boxCenter(line);
		return `(${center.x}, ${center.y}) ${line.text}`;
	});
	if (lines.length > limit) shown.push(`… ${lines.length - limit} more lines not shown`);
	return shown.join("\n");
}

export type TesseractRunner = (image: Buffer) => Promise<string>;

/**
 * Runs `tesseract stdin stdout tsv`. Sparse-text mode suits app windows,
 * where labels sit apart rather than in paragraphs.
 */
/**
 * Where the usual installers put Tesseract. Apps opened from the Finder or the
 * Start menu don't get the shell's PATH, so a Homebrew or Windows install is
 * often not on it.
 */
export function tesseractCandidates(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
): string[] {
	if (platform === "darwin") return ["/opt/homebrew/bin/tesseract", "/usr/local/bin/tesseract"];
	if (platform === "win32") {
		return [
			env.ProgramFiles,
			env["ProgramFiles(x86)"],
			env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs"),
		]
			.filter((dir): dir is string => Boolean(dir))
			.map((dir) => path.join(dir, "Tesseract-OCR", "tesseract.exe"));
	}
	return [];
}

/** Tesseract's path when it is installed somewhere PATH doesn't reach, else "tesseract". */
export function tesseractCommand(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
	exists: (file: string) => boolean = fs.existsSync,
): string {
	return tesseractCandidates(platform, env).find((file) => exists(file)) ?? "tesseract";
}

/** How to install Tesseract on this system. */
export function tesseractInstallHint(platform: NodeJS.Platform = process.platform): string {
	if (platform === "darwin") return "Install it with Homebrew: brew install tesseract";
	if (platform === "win32")
		return "Install it from github.com/UB-Mannheim/tesseract/wiki, keeping the default folder";
	return "Install it with your package manager, for example: sudo apt install tesseract-ocr, sudo dnf install tesseract or sudo pacman -S tesseract tesseract-data-eng";
}

export const runTesseract: TesseractRunner = (image) =>
	new Promise((resolve, reject) => {
		const child = execFile(
			tesseractCommand(),
			["stdin", "stdout", "--psm", "11", "-l", process.env.SHOWRUN_OCR_LANG || "eng", "tsv"],
			{
				encoding: "utf8",
				maxBuffer: 16 * 1024 * 1024,
				timeout: OCR_TIMEOUT_MS,
				// Tesseract's threads mostly wait on each other for one screenshot:
				// a single thread is several times faster on a busy 4-core laptop.
				env: { ...process.env, OMP_THREAD_LIMIT: "1" },
			},
			(error, stdout, stderr) => {
				if (!error) return resolve(stdout);
				if ((error as NodeJS.ErrnoException).code === "ENOENT") {
					return reject(
						new Error(
							`Reading text on screen needs Tesseract. ${tesseractInstallHint()}.`,
						),
					);
				}
				reject(new Error(`tesseract failed${stderr ? `: ${stderr.trim()}` : ""}`));
			},
		);
		child.stdin?.end(image);
	});
