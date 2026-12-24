import {
	type AgentStep,
	type AgentStepBox,
	type AgentStepPoint,
	lacksTarget,
	lacksTypedPlace,
	type StepFindings,
} from "../../../src/shared/agentSteps";
import { OCR_UPSCALE } from "../ocrImage";
import type { ScreenLine, TesseractRunner, TextBox } from "../screenText";
import { labelAt, neighbourOf, neighbourOfPoint } from "./labels";
import { boxAround, cutStrip, readStrip, type Strip } from "./strips";
import { findTypedPlace } from "./typedPlace";
import type { GrayPicture } from "./videoPictures";

// Which button or link a step was on, read from the video itself: the picture
// just before the click still shows it. And where typed text showed up. It
// works for older takes too, and costs a recording nothing.

/** What is read around a step: its row, and a bit above and below. In desktop points. */
const STRIP = { width: 1600, height: 220 };
/** Just before the button went down, when the app has not reacted yet. */
const BEFORE_PRESS_MS = 20;
/** Tesseract readings below this are checked against an earlier picture. */
const SURE = 80;
/** Steps looked into at the same time. */
const PARALLEL = 2;
/** How long an app may need to show a letter. */
const SHOWN_MS = 150;
/** Steps that change nothing on the screen. */
const QUIET = new Set<AgentStep["action"]>(["wait", "chapter", "move"]);

type Reading = { label: ScreenLine | null; near?: ScreenLine };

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
	/** How wide the recorded area was on the desktop, in points. */
	recordedWidth?: number;
	/** After each step. */
	onProgress?(done: number, total: number): void;
};

/** Something to find out about a step, from what the video shows at a few moments. */
type Search = {
	id: string;
	/** In order. */
	moments: number[];
	/** With the pictures of those moments, kept as small as possible. `scale` is their pixels per point. */
	keep(picture: GrayPicture, scale: number): void;
	find(): Promise<StepFindings>;
};

/** What is written on something that a step was on. */
function searchLabel(step: AgentStep, at: AgentStepPoint, ocr: TesseractRunner): Search {
	// A menu can open while the pointer is on its way, so the moment of the
	// click counts. The start of the step is there in case that is unclear.
	const beforePress = (step.pressMs ?? step.startMs) - BEFORE_PRESS_MS;
	const strips: Strip[] = [];
	let enlarged: 1 | typeof OCR_UPSCALE = OCR_UPSCALE;
	const reading = async (strip: Strip): Promise<Reading> => {
		const lines = await readStrip(strip, ocr, enlarged);
		const point = { x: at.cx * strip.whole.width, y: at.cy * strip.whole.height };
		const label = labelAt(lines, point);
		return {
			label,
			near: label ? neighbourOf(lines, label) : neighbourOfPoint(lines, point),
		};
	};
	return {
		id: step.id,
		moments: beforePress > step.startMs ? [step.startMs, beforePress] : [step.startMs],
		keep(picture, scale) {
			// On a high-density screen the letters are large enough as they are.
			if (scale >= 1.5) enlarged = 1;
			const point = { x: at.cx * picture.width, y: at.cy * picture.height };
			const size = { width: STRIP.width * scale, height: STRIP.height * scale };
			strips.push(cutStrip(picture, boxAround(picture, point, size)));
		},
		async find() {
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
			return {
				...(best.label ? { label: best.label.text, box: box(best.label) } : {}),
				...(best.near ? { near: { text: best.near.text, box: box(best.near) } } : {}),
			};
		},
	};
}

/** Where typed text showed up. */
function searchTypedPlace(steps: readonly AgentStep[], index: number): Search {
	const { id, startMs, endMs, text } = steps[index];
	const clicked = steps
		.slice(0, index)
		.reverse()
		.find(({ action, at }) => at && (action === "click" || action === "drag"))?.at;
	const next = steps.slice(index + 1).find(({ action }) => !QUIET.has(action));
	const nextMs = next ? (next.pressMs ?? next.startMs) - BEFORE_PRESS_MS : endMs + SHOWN_MS;
	const pictures: GrayPicture[] = [];
	let scale = 1;
	return {
		id,
		moments: [
			Math.max(0, startMs - BEFORE_PRESS_MS),
			(startMs + endMs + SHOWN_MS) / 2,
			Math.max(endMs, Math.min(endMs + SHOWN_MS, nextMs)),
		],
		keep(picture, pixels) {
			pictures.push(picture);
			scale = pixels;
		},
		async find() {
			const [before, middle, after] = pictures;
			const typedAt = findTypedPlace({
				pictures: [before, middle, after],
				letters: text?.length,
				clicked,
				scale,
			});
			return typedAt ? { typedAt } : {};
		},
	};
}

/** What the video tells about each step that isn't fully known, by the step's id. */
export async function findStepTargets(
	steps: readonly AgentStep[],
	{ pictures, ocr, recordedWidth, onProgress }: StepTargetOptions,
): Promise<Map<string, StepFindings>> {
	const targets = new Map<string, StepFindings>();
	const searches = steps.flatMap((step, index) => {
		if (step.at && lacksTarget(step)) return [searchLabel(step, step.at, ocr)];
		return lacksTypedPlace(step) ? [searchTypedPlace(steps, index)] : [];
	});
	const moments = searches
		.flatMap((search) =>
			search.moments.map((ms, index) => ({
				ms,
				search,
				isLast: index === search.moments.length - 1,
			})),
		)
		.sort((a, b) => a.ms - b.ms);
	if (!moments.length) return targets;

	let done = 0;
	const finish = async ({ id, find }: Search) => {
		targets.set(id, await find());
		onProgress?.(++done, searches.length);
	};
	const running = new Set<Promise<void>>();
	let next = 0;
	for await (const picture of pictures(moments.map(({ ms }) => ms))) {
		const { search, isLast } = moments[next++];
		search.keep(picture, recordedWidth ? picture.width / recordedWidth : 1);
		if (!isLast) continue;
		const work = finish(search).finally(() => running.delete(work));
		// A failure is thrown by one of the waits below, not as an unhandled one.
		work.catch(() => undefined);
		running.add(work);
		if (running.size >= PARALLEL) await Promise.race(running);
	}
	await Promise.all(running);
	return targets;
}
