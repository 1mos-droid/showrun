import type { FrameRenderer } from "@/lib/exporter/modernFrameRenderer";
import {
	type FinishedFrames,
	type FinishedVideo,
	finishedScene,
	InaccurateSeek,
	openFinishedFrames,
} from "../export/finishedFrames";
import type { TakeSteps } from "../steps/useTakeSteps";
import { getTimelineDurationMs } from "../types";
import { evenSamples, reviewBounds, reviewTimeline } from "./agentPreviewReview";

export type AgentPreviewCommand = { kind: "preview"; revision: string } & (
	| { mode: "frames"; timesMs: number[] }
	| { mode: "sheet" | "review"; startMs?: number; endMs?: number; count: number }
);

function visibleBoxes(renderer: FrameRenderer) {
	const boxes = [];
	const sprites = renderer.annotations.annotationSprites.map(({ annotation, sprite }) => ({
		id: annotation.id,
		sprite,
	}));
	if (renderer.scene.webcamRootContainer?.visible && renderer.webcam.webcamSprite)
		sprites.push({ id: "webcam", sprite: renderer.webcam.webcamSprite });
	if (renderer.captions.captionSprite)
		sprites.push({ id: "captions", sprite: renderer.captions.captionSprite });
	for (const { id, sprite } of sprites) {
		if (!sprite.visible || sprite.alpha <= 0) continue;
		const { x, y, width, height } = sprite.getBounds();
		boxes.push({ id, x, y, width, height });
	}
	return boxes;
}

export async function renderAgentPreview(
	input: FinishedVideo & { take: Pick<TakeSteps, "typed"> },
	request: AgentPreviewCommand,
	stillCurrent: () => boolean,
) {
	const durationMs = getTimelineDurationMs(input.timeline.clipRegions, 0);
	if (!input.videoPath || !durationMs || !stillCurrent())
		return { error: "Preview unavailable. Inspect the editor again." };
	let timesMs: number[];
	let review: ReturnType<typeof reviewTimeline> | undefined;
	if (request.mode === "frames") {
		timesMs = request.timesMs;
		if (
			!Array.isArray(timesMs) ||
			!timesMs.length ||
			timesMs.length > 6 ||
			timesMs.some(
				(ms, i) =>
					!Number.isSafeInteger(ms) ||
					ms < 0 ||
					ms >= durationMs ||
					(i > 0 && ms <= timesMs[i - 1]),
			)
		)
			return { error: "Use 1–6 increasing timeline times before the project ends." };
	} else if (request.mode === "sheet" || request.mode === "review") {
		const { startMs = 0, endMs = durationMs, count } = request;
		if (
			![startMs, endMs, count].every(Number.isSafeInteger) ||
			startMs < 0 ||
			endMs > durationMs ||
			count < 2 ||
			count > 12 ||
			endMs - startMs < count
		)
			return { error: "Choose 2–12 samples inside the edited timeline." };
		const range = { startMs, endMs, count };
		if (request.mode === "review")
			review = reviewTimeline(finishedScene(input), durationMs, range, input.take.typed);
		timesMs = review?.timesMs ?? evenSamples(range);
	} else return { error: "Unknown preview mode." };

	const sheet = request.mode !== "frames";
	const abort = new AbortController();
	const timeout = setTimeout(() => abort.abort(), 25000);
	let frames: FinishedFrames | undefined;
	try {
		frames = await openFinishedFrames(input, {
			longSide: sheet ? 400 : 960,
			signal: abort.signal,
		});
		if (!stillCurrent()) return { error: "Editor changed during preview." };
		const { width, height, renderer } = frames;
		const columns = sheet ? Math.ceil(Math.sqrt(timesMs.length)) : 1;
		const tileHeight = height + (sheet ? 24 : 0);
		const canvas = document.createElement("canvas");
		canvas.width = columns * width;
		canvas.height = tileHeight * (sheet ? Math.ceil(timesMs.length / columns) : 1);
		const ctx = canvas.getContext("2d", { alpha: false });
		if (!ctx) return { error: "Canvas unavailable." };
		ctx.font = "14px monospace";
		ctx.fillStyle = "#ffffff";
		const jpeg = () => canvas.toDataURL("image/jpeg", 0.86).split(",")[1];
		const images: string[] = [];
		const samples = [];
		const bounds = [];
		for (const [index, timeMs] of timesMs.entries()) {
			if (!stillCurrent()) return { error: "Editor changed during preview." };
			const frame = await frames.draw(timeMs);
			const x = (index % columns) * width,
				y = sheet ? Math.floor(index / columns) * tileHeight : 0;
			ctx.drawImage(frame.canvas, x, y, width, height);
			if (sheet) ctx.fillText(timeMs + " ms", x + 4, y + height + 17, width - 8);
			else images.push(jpeg());
			samples.push({ timeMs, sourceMs: frame.sourceMs, zoom: frame.zoom });
			if (review && frame.sourceMs !== null)
				bounds.push(...reviewBounds(visibleBoxes(renderer), width, height, timeMs));
		}
		if (!stillCurrent()) return { error: "Editor changed during preview." };
		abort.signal.throwIfAborted();
		if (sheet) images.push(jpeg());
		if (images.reduce((n, s) => n + s.length, 0) > 3500000)
			return { error: "Request fewer preview frames." };
		const findings = review ? [...review.findings, ...bounds] : [];
		return {
			revision: request.revision,
			durationMs,
			width,
			height,
			timesMs,
			samples,
			images,
			...(review && {
				zoomCount: review.zoomCount,
				overlayCount: review.overlayCount,
				candidateCount: review.candidateCount,
				findings: findings.slice(0, 60),
				findingCount: findings.length,
				needsReview: findings.length > 0,
			}),
		};
	} catch (error) {
		if (abort.signal.aborted) return { error: "Preview timed out. Request fewer frames." };
		return {
			error:
				error instanceof InaccurateSeek
					? error.message
					: "Could not render preview. Ensure all project media is available.",
		};
	} finally {
		clearTimeout(timeout);
		frames?.close();
	}
}
