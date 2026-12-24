import type { AgentStepBox } from "../../../shared/agentSteps";
import type { GuidePicture } from "../../../shared/exportFolder";
import { type FinishedVideo, openFinishedFrames } from "../export/finishedFrames";
import type { GuidePlan, GuidePicture as PlannedPicture } from "./guidePlan";

// The guide's pictures are frames of the finished video, so blurs, zooms and
// the background are there, too.

const LONG_SIDE = 1600;
const QUALITY = 0.9;
/** Showrun's cobalt. A guide looks the same in every theme. */
const MARK_COLOR = "#3967df";
const HALO_COLOR = "#ffffff";
/** How wide the mark's line is, on a picture of the full size. */
const LINE = 4;

type Point = { x: number; y: number };
type Rect = Point & { width: number; height: number };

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

/** What is marked, with some space around it, inside of the picture. Null when it can't be seen. */
export function markAround(target: Rect, picture: { width: number; height: number }): Rect | null {
	const unit = Math.max(picture.width, picture.height) / LONG_SIDE;
	const isPoint = target.width === 0 && target.height === 0;
	// The words on a button are smaller than the button.
	const space = isPoint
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

export type GuidePictures = { steps: Map<string, GuidePicture>; result: GuidePicture };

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
			// A picture stands still, and the guide says in words what captions say.
			appearance: { ...input.appearance, zoomMotionBlur: 0, cursorMotionBlur: 0 },
			timeline: { ...input.timeline, autoCaptions: [] },
		},
		{ longSide: LONG_SIDE, signal },
	);
	try {
		const { width, height } = frames;
		const unit = Math.max(width, height) / LONG_SIDE;
		const canvas = document.createElement("canvas");
		canvas.width = width;
		canvas.height = height;
		const context = canvas.getContext("2d", { alpha: false });
		if (!context) throw new Error("Canvas unavailable.");

		const placeOf = ({ x, y, width, height }: AgentStepBox): Rect | null => {
			const corners = [
				frames.placeOf({ x, y }),
				frames.placeOf({ x: x + width, y: y + height }),
			];
			const points = corners.flatMap((corner) => corner ?? []);
			return points.length === corners.length ? boundsOf(points) : null;
		};
		const draw = async ({ atMs, mark, to }: PlannedPicture, name: string) => {
			const last = Math.max(0, frames.durationMs - 1);
			const frame = await frames.draw(Math.min(atMs, last));
			context.drawImage(frame.canvas, 0, 0, width, height);
			const place = mark && placeOf(mark);
			const around = place && markAround(place, { width, height });
			if (around) {
				const path = new Path2D();
				const { x, y } = around;
				const radius =
					place.width === 0 && place.height === 0 ? around.width / 2 : 10 * unit;
				path.roundRect(x, y, around.width, around.height, radius);
				drawLine(context, path, unit);
				const end = to && frames.placeOf({ x: to.cx, y: to.cy });
				if (end) {
					const center = { x: x + around.width / 2, y: y + around.height / 2 };
					drawLine(context, arrow(center, end, unit), unit);
				}
			}
			const data = canvas.toDataURL("image/jpeg", QUALITY).split(",")[1] ?? "";
			return { name, width, height, data };
		};

		const pictures = new Map<string, GuidePicture>();
		const count = steps.length + 1;
		const digits = Math.max(2, String(steps.length).length);
		for (const [index, step] of steps.entries()) {
			onPicture(index, count);
			const name = `step-${String(index + 1).padStart(digits, "0")}.jpg`;
			pictures.set(step.id, await draw(step, name));
		}
		onPicture(steps.length, count);
		return { steps: pictures, result: await draw(result, "result.jpg") };
	} finally {
		frames.close();
	}
}
