import { getRenderableVideoUrl } from "@/lib/assetPath";
import type { FrameRenderer } from "@/lib/exporter/modernFrameRenderer";
import {
	findClipAtTimelineTime,
	getTimelineDurationMs,
	mapTimelineTimeToSourceTime,
} from "../types";
import { buildExportRenderOptions } from "./buildExportRenderOptions";
import type { useEditorExportController } from "./useEditorExportController";

// Single pictures of the finished video, with everything an export has: zooms,
// background, notes, captions and blurs.

export type FinishedVideo = Parameters<typeof useEditorExportController>[0];

export type FinishedFrame = {
	canvas: HTMLCanvasElement;
	/** Where the recording is at that moment, or null between two clips. */
	sourceMs: number | null;
	/** How far the camera is zoomed in, or null between two clips. */
	zoom: number | null;
};

/** The recording can't be shown at the very moment that was asked for. */
export class InaccurateSeek extends Error {}

/** Everything that decides how the finished video looks. */
export function finishedScene(input: FinishedVideo) {
	const container = input.videoPlaybackRef.current?.containerRef?.current;
	return buildExportRenderOptions({
		...input,
		previewWidth: container?.clientWidth || 1920,
		previewHeight: container?.clientHeight || 1080,
		shadowIntensity: input.appearance.shadowIntensity,
		onProgress: () => undefined,
	});
}

function waitFor(video: HTMLVideoElement, event: "loadeddata" | "seeked", signal: AbortSignal) {
	signal.throwIfAborted();
	return new Promise<void>((resolve, reject) => {
		const finish = () => {
			video.removeEventListener(event, ready);
			video.removeEventListener("error", fail);
			signal.removeEventListener("abort", fail);
		};
		const ready = () => {
			finish();
			resolve();
		};
		const fail = () => {
			finish();
			reject(new Error("Preview unavailable"));
		};
		video.addEventListener(event, ready);
		video.addEventListener("error", fail);
		signal.addEventListener("abort", fail);
	});
}

/**
 * Draws moments of the finished video, one after the other. It has a media
 * element of its own, so the editor's video stays where it is.
 */
export async function openFinishedFrames(
	input: FinishedVideo,
	{ longSide, signal }: { longSide: number; signal: AbortSignal },
) {
	const { videoPath } = input;
	const clips = input.timeline.clipRegions;
	if (!videoPath) throw new Error("Preview unavailable");
	const size = input.dimensions.canvasDimensions;
	const scale = longSide / Math.max(size.width, size.height);
	const width = Math.max(1, Math.round(size.width * scale));
	const height = Math.max(1, Math.round(size.height * scale));
	const sourceAt = (ms: number) => mapTimelineTimeToSourceTime(ms, clips);

	const video = document.createElement("video");
	video.muted = true;
	video.preload = "auto";
	video.crossOrigin = "anonymous";
	let renderer: FrameRenderer | undefined;
	const stopWaiting = () => renderer?.cancelPendingMedia();
	signal.addEventListener("abort", stopWaiting);
	const close = () => {
		signal.removeEventListener("abort", stopWaiting);
		video.removeAttribute("src");
		video.load();
		renderer?.destroy();
	};
	try {
		const [{ FrameRenderer }, url] = await Promise.all([
			import("@/lib/exporter/modernFrameRenderer"),
			getRenderableVideoUrl(videoPath),
		]);
		const loaded = waitFor(video, "loadeddata", signal);
		video.src = url;
		await loaded;
		renderer = new FrameRenderer({
			...finishedScene(input),
			timelineEffects: true,
			width,
			height,
			videoWidth: video.videoWidth,
			videoHeight: video.videoHeight,
			sampleSourceTimeMs: sourceAt,
		});
		await renderer.initialize();
	} catch (error) {
		close();
		throw error;
	}
	const drawn = renderer;

	return {
		width,
		height,
		durationMs: getTimelineDurationMs(clips, 0),
		renderer: drawn,
		close,
		/** Draws a moment of the timeline. The canvas is used again for the next one. */
		async draw(timeMs: number): Promise<FinishedFrame> {
			signal.throwIfAborted();
			const sourceMs = sourceAt(timeMs);
			const isGap = !findClipAtTimelineTime(timeMs, clips);
			if (!isGap && Math.abs(video.currentTime - sourceMs / 1000) > 0.0001) {
				const target = Number.isFinite(video.duration)
					? Math.min(sourceMs / 1000, Math.max(0, video.duration - 0.001))
					: sourceMs / 1000;
				const sought = waitFor(video, "seeked", signal);
				video.currentTime = target;
				await sought;
				if (Math.abs(video.currentTime - sourceMs / 1000) > 0.12)
					throw new InaccurateSeek("Cannot seek this source accurately.");
			}
			const frame = isGap ? null : new VideoFrame(video, { timestamp: sourceMs * 1000 });
			try {
				await drawn.renderFrame(
					frame,
					sourceMs * 1000,
					sourceMs * 1000,
					undefined,
					timeMs * 1000,
				);
			} finally {
				frame?.close();
			}
			return {
				canvas: drawn.getCanvas(),
				sourceMs: isGap ? null : sourceMs,
				zoom: isGap ? null : Number(drawn.motion.animationState.appliedScale.toFixed(3)),
			};
		},
		/** Where a place in the recording is in the picture that was drawn last, in its pixels. */
		placeOf({ x, y }: { x: number; y: number }) {
			const sprite = drawn.scene.videoSprite;
			if (!sprite) return null;
			const { width, height } = sprite.texture;
			return sprite.toGlobal({ x: x * width, y: y * height });
		},
	};
}

export type FinishedFrames = Awaited<ReturnType<typeof openFinishedFrames>>;
