import type { AgentStepBox } from "../../../shared/agentSteps";
import type { GuidePicture } from "../../../shared/exportFolder";
import { type FinishedVideo, openFinishedFrames } from "../export/finishedFrames";
import { CLOSEST, closenessFor, partAround } from "./closeUp";
import { areaAround, findControl, type Rect } from "./findControl";
import type { GuidePlan, GuidePicture as PlannedPicture } from "./guidePlan";

// The guide's pictures are frames of the finished video, so its blurs, notes and
// background are there, too. Its zooms aren't: a camera on its way to a button
// says little in a picture that stands still.

const LONG_SIDE = 1600;
const QUALITY = 0.9;
/** Showrun's cobalt. A guide looks the same in every theme. */
const MARK_COLOR = "#3967df";
const HALO_COLOR = "#ffffff";
/** How wide the mark's line is, on a picture of the full size. */
const LINE = 4;

type Point = { x: number; y: number };

/** The rectangle around some points. */
function boundsOf(points: readonly Point[]): Rect {
	const x = Math.min(...points.map((point) => point.x));
	const y = Math.min(...points.map((point) => point.y));
	return {
		x,
		y,
		width: Math.max(...points.map((point) => point.x)) - x,
		height: Math.max(...points.map((point) => point.y)) - y,
	};
}

const cornersOf = ({ x, y, width, height }: AgentStepBox): Point[] => [
	{ x, y },
	{ x: x + width, y: y + height },
];

type Size = { width: number; height: number };

const isPoint = ({ width, height }: Size) => width === 0 && height === 0;

/** What is marked, with some space around it, inside of the picture. Null when it can't be seen. */
export function markAround(target: Rect, picture: Size, isControl = false): Rect | null {
	const unit = Math.max(picture.width, picture.height) / LONG_SIDE;
	const space = isControl
		? 7 * unit
		: isPoint(target)
			? 30 * unit
			: Math.min(24 * unit, Math.max(8 * unit, target.height * 0.45));
	const edge = (LINE / 2 + 2) * unit;
	const left = Math.max(edge, target.x - space);
	const top = Math.max(edge, target.y - space);
	const right = Math.min(picture.width - edge, target.x + target.width + space);
	const bottom = Math.min(picture.height - edge, target.y + target.height + space);
	const isSeen =
		target.x < picture.width &&
		target.y < picture.height &&
		target.x + target.width >= 0 &&
		target.y + target.height >= 0;
	return isSeen && right > left && bottom > top
		? { x: left, y: top, width: right - left, height: bottom - top }
		: null;
}

/** Draws a line that shows on every background. */
function drawLine(context: CanvasRenderingContext2D, path: Path2D, unit: number) {
	context.lineJoin = "round";
	context.lineCap = "round";
	context.strokeStyle = HALO_COLOR;
	context.lineWidth = LINE * 2 * unit;
	context.stroke(path);
	context.strokeStyle = MARK_COLOR;
	context.lineWidth = LINE * unit;
	context.stroke(path);
}

function arrow(from: Point, to: Point, unit: number): Path2D {
	const path = new Path2D();
	const angle = Math.atan2(to.y - from.y, to.x - from.x);
	const head = 18 * unit;
	path.moveTo(from.x, from.y);
	path.lineTo(to.x, to.y);
	for (const side of [-0.5, 0.5]) {
		path.moveTo(to.x, to.y);
		path.lineTo(to.x - head * Math.cos(angle + side), to.y - head * Math.sin(angle + side));
	}
	return path;
}

export type GuidePictures = { steps: Map<string, GuidePicture>; result?: GuidePicture };

/** Takes all pictures of a guide. The recording that the editor shows isn't touched. */
export async function drawGuide(
	input: FinishedVideo,
	{ sections, result }: GuidePlan,
	{ signal, onPicture }: { signal: AbortSignal; onPicture(done: number, count: number): void },
): Promise<GuidePictures> {
	const steps = sections.flatMap((section) =>
		section.steps.flatMap(({ id, picture }) => (picture ? [{ id, ...picture }] : [])),
	);
	const frames = await openFinishedFrames(
		{
			...input,
			effectiveZoomRegions: [],
			// The guide says in words what captions say.
			appearance: { ...input.appearance, zoomMotionBlur: 0, cursorMotionBlur: 0 },
			timeline: { ...input.timeline, autoCaptions: [] },
		},
		{ longSide: LONG_SIDE * CLOSEST, signal },
	);
	try {
		const width = Math.round(frames.width / CLOSEST);
		const height = Math.round(frames.height / CLOSEST);
		const unit = Math.max(width, height) / LONG_SIDE;
		const canvas = document.createElement("canvas");
		canvas.width = width;
		canvas.height = height;
		const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
		if (!context) throw new Error("Canvas unavailable.");
		context.imageSmoothingQuality = "high";

		/** Where places of the recording are in a frame. It has to be drawn first. */
		const boundsInFrame = (places: readonly Point[]): Rect | null => {
			const points = places.flatMap((place) => frames.placeOf(place) ?? []);
			return points.length && points.length === places.length ? boundsOf(points) : null;
		};
		let closeness: number | undefined;
		const measure = () =>
			closenessFor(
				steps.flatMap(({ mark }) => {
					const words = mark && boundsInFrame(cornersOf(mark));
					return words ? [words.height / CLOSEST] : [];
				}),
			);
		/** The button or the field that has these words on it. */
		const controlAround = (words: Rect): Rect | null => {
			if (isPoint(words) || !markAround(words, { width, height })) return null;
			const area = areaAround(words, { width, height });
			const { x, y } = area;
			const pixels = context.getImageData(x, y, area.width, area.height);
			const found = findControl(pixels, { ...words, x: words.x - x, y: words.y - y });
			return found && { ...found, x: found.x + x, y: found.y + y };
		};
		const draw = async ({ atMs, mark, to }: PlannedPicture, name: string) => {
			const last = Math.max(0, frames.durationMs - 1);
			const frame = await frames.draw(Math.min(atMs, last));
			closeness ??= measure();
			const end = to && { x: to.cx, y: to.cy };
			const about = mark && boundsInFrame([...cornersOf(mark), ...(end ? [end] : [])]);
			const part = partAround(about ?? null, frames, closeness);
			const scale = width / part.width;
			const { x: left, y: top } = part;
			context.drawImage(
				frame.canvas,
				left,
				top,
				part.width,
				part.height,
				0,
				0,
				width,
				height,
			);
			const placeOf = (places: readonly Point[]): Rect | null => {
				const found = boundsInFrame(places);
				return (
					found && {
						x: (found.x - left) * scale,
						y: (found.y - top) * scale,
						width: found.width * scale,
						height: found.height * scale,
					}
				);
			};
			const place = mark && placeOf(cornersOf(mark));
			const control = place && controlAround(place);
			const around =
				place && markAround(control ?? place, { width, height }, Boolean(control));
			if (around) {
				const path = new Path2D();
				const { x, y } = around;
				const radius = isPoint(place) ? around.width / 2 : 12 * unit;
				path.roundRect(x, y, around.width, around.height, radius);
				drawLine(context, path, unit);
				const target = end && placeOf([end]);
				if (target) {
					const center = { x: x + around.width / 2, y: y + around.height / 2 };
					drawLine(context, arrow(center, target, unit), unit);
				}
			}
			const data = canvas.toDataURL("image/jpeg", QUALITY).split(",")[1] ?? "";
			return { name, width, height, data };
		};

		const pictures = new Map<string, GuidePicture>();
		const count = steps.length + (result ? 1 : 0);
		const digits = Math.max(2, String(steps.length).length);
		for (const [index, step] of steps.entries()) {
			onPicture(index, count);
			const name = `step-${String(index + 1).padStart(digits, "0")}.jpg`;
			pictures.set(step.id, await draw(step, name));
		}
		if (!result) return { steps: pictures };
		onPicture(steps.length, count);
		return { steps: pictures, result: await draw(result, "result.jpg") };
	} finally {
		frames.close();
	}
}
