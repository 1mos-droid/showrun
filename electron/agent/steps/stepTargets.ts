import type { AgentStep, AgentStepBox, AgentStepPoint } from "../../../src/shared/agentSteps";
import { OCR_UPSCALE, prepareLuma } from "../ocrImage";
import {
	parseTesseractTsv,
	type ScreenLine,
	splitLabels,
	type TesseractRunner,
	type TextBox,
} from "../screenText";
import { labelAt, neighbourOf, neighbourOfPoint } from "./labels";
import type { GrayPicture } from "./videoPictures";

// Which button or link a step was on, read from the video itself: the picture
// just before the click still shows it. It works for older takes too, and
// costs a recording nothing.

/** What is read around a step: its row, and a bit above and below. In desktop points. */
const STRIP = { width: 1600, height: 220 };
/** Just before the button went down, when the app has not reacted yet. */
const BEFORE_PRESS_MS = 20;
/** Tesseract readings below this are checked against an earlier picture. */
const SURE = 80;
/** Strips read at the same time. */
const PARALLEL = 2;

export type StepTarget = Pick<AgentStep, "label" | "box" | "near">;

/** Part of a picture, and where it was in it. */
type Strip = GrayPicture & { x: number; y: number; whole: { width: number; height: number } };

type Reading = { label: ScreenLine | null; near?: ScreenLine };

/** Steps on something whose name isn't known yet. */
export const lacksTarget = (step: AgentStep) =>
	Boolean(step.at) &&
	!step.label &&
	!step.near &&
	(step.action === "click" || step.action === "drag" || step.action === "move");

function cutStrip(picture: GrayPicture, at: AgentStepPoint, scale: number): Strip {
	const width = Math.min(picture.width, Math.round(STRIP.width * scale));
	const height = Math.min(picture.height, Math.round(STRIP.height * scale));
	const start = (fraction: number, whole: number, part: number) =>
		Math.min(whole - part, Math.max(0, Math.round(fraction * whole - part / 2)));
	const x = start(at.cx, picture.width, width);
	const y = start(at.cy, picture.height, height);
	const luma = new Uint8Array(width * height);
	for (let row = 0; row < height; row++) {
		const from = (y + row) * picture.width + x;
		luma.set(picture.luma.subarray(from, from + width), row * width);
	}
	return { luma, width, height, x, y, whole: picture };
}

/** The labels in a strip, in the pixels of the whole picture. */
async function readStrip(strip: Strip, scale: number, ocr: TesseractRunner) {
	// On a high-density screen the letters are large enough as they are.
	const enlarged = scale >= 1.5 ? 1 : OCR_UPSCALE;
	const image = await prepareLuma(strip.luma, strip.width, strip.height, enlarged);
	const place = <T extends TextBox>(box: T): T => ({
		...box,
		x: strip.x + box.x / enlarged,
		y: strip.y + box.y / enlarged,
		width: box.width / enlarged,
		height: box.height / enlarged,
	});
	return splitLabels(parseTesseractTsv(await ocr(image)))
		.map((line) => ({ ...place(line), words: line.words.map(place) }))
		.filter((line) => {
			// Text cut in half by the strip's edge reads as nonsense.
			const above = strip.y > 0 && line.y <= strip.y + 1;
			const below =
				strip.y + strip.height < strip.whole.height &&
				line.y + line.height >= strip.y + strip.height - 1;
			return !above && !below;
		});
}

/** Two boxes on the same spot, as when the pointer covers part of a label in one of them. */
function overlap(a: TextBox, b: TextBox) {
	const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
	const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
	return width > 0 && height > 0.5 * Math.min(a.height, b.height);
}

export type StepTargetOptions = {
	/** The pictures of the take at these moments, in order. */
	pictures(timesMs: number[]): AsyncIterable<GrayPicture>;
	ocr: TesseractRunner;
	/** When a mouse button went down, where that is known. */
	pressesMs?: readonly number[];
	/** How wide the recorded area was on the desktop, in points. */
	recordedWidth?: number;
	/** After each step. */
	onProgress?(done: number, total: number): void;
};

/** What each step that lacks a target was on, by the step's id. */
export async function findStepTargets(
	steps: readonly AgentStep[],
	{ pictures, ocr, pressesMs = [], recordedWidth, onProgress }: StepTargetOptions,
): Promise<Map<string, StepTarget>> {
	const targets = new Map<string, StepTarget>();
	type Job = { step: AgentStep; at: AgentStepPoint; strips: Strip[]; missing: number };
	const moments: Array<{ ms: number; job: Job }> = [];
	for (const step of steps) {
		if (!step.at || !lacksTarget(step)) continue;
		const job: Job = { step, at: step.at, strips: [], missing: 1 };
		moments.push({ ms: step.startMs, job });
		// A menu can open while the pointer is on its way, so the moment of the
		// click counts. The start of the step is there in case that is unclear.
		const press = pressesMs.find((ms) => ms >= step.startMs && ms <= step.endMs + 100);
		if (press !== undefined && press - BEFORE_PRESS_MS > step.startMs) {
			moments.push({ ms: press - BEFORE_PRESS_MS, job });
			job.missing++;
		}
	}
	if (!moments.length) return targets;
	moments.sort((a, b) => a.ms - b.ms);
	const total = new Set(moments.map(({ job }) => job)).size;
	let done = 0;

	const read = async ({ step, at, strips }: Job, scale: number) => {
		const reading = async (strip: Strip): Promise<Reading> => {
			const lines = await readStrip(strip, scale, ocr);
			const point = { x: at.cx * strip.whole.width, y: at.cy * strip.whole.height };
			const label = labelAt(lines, point);
			return {
				label,
				near: label ? neighbourOf(lines, label) : neighbourOfPoint(lines, point),
			};
		};
		const [start, press] = strips;
		let best = await reading(press ?? start);
		if (press && (best.label?.confidence ?? 0) < SURE) {
			const earlier = await reading(start);
			const same = best.label && earlier.label && overlap(best.label, earlier.label);
			if (
				!best.label ||
				(same && (earlier.label?.confidence ?? 0) > (best.label?.confidence ?? 0))
			)
				best = earlier.label || !best.near ? earlier : best;
		}
		const { width, height } = start.whole;
		const box = (line: TextBox): AgentStepBox => ({
			x: line.x / width,
			y: line.y / height,
			width: line.width / width,
			height: line.height / height,
		});
		targets.set(step.id, {
			...(best.label ? { label: best.label.text, box: box(best.label) } : {}),
			...(best.near ? { near: { text: best.near.text, box: box(best.near) } } : {}),
		});
		onProgress?.(++done, total);
	};

	const running = new Set<Promise<void>>();
	let next = 0;
	for await (const picture of pictures(moments.map(({ ms }) => ms))) {
		const { job } = moments[next++];
		const scale = recordedWidth ? picture.width / recordedWidth : 1;
		job.strips.push(cutStrip(picture, job.at, scale));
		if (--job.missing) continue;
		const work = read(job, scale).finally(() => running.delete(work));
		// A failure is thrown by one of the waits below, not as an unhandled one.
		work.catch(() => undefined);
		running.add(work);
		if (running.size >= PARALLEL) await Promise.race(running);
	}
	await Promise.all(running);
	return targets;
}
