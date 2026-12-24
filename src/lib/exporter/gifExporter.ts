import {
	buildGifFrameRendererConfig,
	type GifExporterConfig,
	getGifFrameDelay,
	getGifRepeat,
} from "./gifExporterConfig";

export {
	buildGifFrameRendererConfig,
	calculateOutputDimensions,
	type GifExporterConfig,
	getGifFrameDelay,
	getGifRepeat,
} from "./gifExporterConfig";

import { FrameRenderer } from "./frameRenderer";

import { StreamingVideoDecoder } from "./streamingDecoder";

import { StreamingGifEncoder } from "./streamingGifEncoder";

import type { ExportResult } from "./types";

const PROGRESS_SAMPLE_WINDOW_MS = 1_000;

export class GifExporter {
	private config: GifExporterConfig;
	private streamingDecoder: StreamingVideoDecoder | null = null;
	private renderer: FrameRenderer | null = null;
	private encoder: StreamingGifEncoder | null = null;
	private cancelled = false;
	private exportStartTimeMs = 0;
	private progressSampleStartTimeMs = 0;
	private progressSampleStartFrame = 0;
	private lastRenderFps: number | undefined;

	constructor(config: GifExporterConfig) {
		this.config = config;
	}

	async export(): Promise<ExportResult> {
		try {
			this.cleanup();
			this.cancelled = false;
			this.exportStartTimeMs = this.getNowMs();
			this.progressSampleStartTimeMs = this.exportStartTimeMs;
			this.progressSampleStartFrame = 0;
			this.lastRenderFps = undefined;

			// Initialize streaming decoder and load video metadata
			this.streamingDecoder = new StreamingVideoDecoder({
				onDiagnostic: this.config.onDiagnostic,
				maxDecodeQueue: this.config.maxDecodeQueue ?? 4,
				maxPendingFrames: this.config.maxPendingFrames ?? 4,
			});
			this.config.onStage?.("read-source-metadata");
			const videoInfo = await this.streamingDecoder.loadMetadata(this.config.videoUrl);
			if (this.cancelled) throw new Error("Export cancelled");

			// Initialize frame renderer
			this.renderer = new FrameRenderer(buildGifFrameRendererConfig(this.config, videoInfo));
			this.config.onStage?.("initialize-renderer");
			await this.renderer.initialize();
			if (this.cancelled) throw new Error("Export cancelled");

			// Calculate effective duration and frame count (excluding trim regions)
			const effectiveDuration = this.streamingDecoder.getEffectiveDuration(
				this.config.trimRegions,
				this.config.speedRegions,
				this.config.clipRegions,
			);
			const totalFrames = Math.ceil(effectiveDuration * this.config.frameRate);

			let draining = false;
			this.config.onStage?.("create-gif-encoder");
			this.encoder = new StreamingGifEncoder({
				width: this.config.width,
				height: this.config.height,
				repeat: getGifRepeat(this.config.loop),
				onFrameEncoded: (completed) => {
					if (!draining && !this.cancelled) this.reportProgress(completed, totalFrames);
				},
			});

			console.log("[GifExporter] Original duration:", videoInfo.duration, "s");
			console.log("[GifExporter] Effective duration:", effectiveDuration, "s");
			console.log("[GifExporter] Total frames to export:", totalFrames);
			console.log("[GifExporter] Frame rate:", this.config.frameRate, "FPS");
			console.log("[GifExporter] Loop:", this.config.loop ? "infinite" : "once");
			console.log("[GifExporter] Using streaming decode (web-demuxer + VideoDecoder)");

			let frameIndex = 0;
			const frameDurationUs = 1_000_000 / this.config.frameRate;

			// Stream decode and process frames — no seeking!
			this.config.onStage?.("decode-frame", 0);
			await this.streamingDecoder.decodeAll(
				this.config.frameRate,
				this.config.trimRegions,
				this.config.speedRegions,
				async (videoFrame, _exportTimestampUs, sourceTimestampMs, cursorTimestampMs) => {
					if (this.cancelled) {
						return;
					}

					const sourceTimestampUs = sourceTimestampMs * 1000;
					const cursorTimestampUs = cursorTimestampMs * 1000;
					this.config.onStage?.("render-frame", frameIndex);
					await this.renderer!.renderFrame(
						videoFrame,
						sourceTimestampUs,
						cursorTimestampUs,
						frameDurationUs,
						frameIndex * frameDurationUs,
					);

					if (this.cancelled) throw new Error("Export cancelled");
					this.config.onStage?.("encode-gif-frame", frameIndex);
					await this.encoder!.addFrame(
						this.renderer!.getCanvas(),
						getGifFrameDelay(frameIndex, this.config.frameRate),
					);
					frameIndex++;
					this.config.onStage?.("decode-frame", frameIndex);
				},
				this.config.clipRegions,
			);

			if (this.cancelled) {
				return { success: false, error: "Export cancelled" };
			}

			// Raw frames have already been encoded alongside rendering. Only the
			// bounded tail of worker jobs remains; duration is unknown until it drains.
			draining = true;
			this.config.onProgress?.({
				currentFrame: frameIndex,
				totalFrames: frameIndex,
				percentage: 95,
				estimatedTimeRemaining: Number.POSITIVE_INFINITY,
				phase: "finalizing",
				renderFps: this.lastRenderFps,
			});
			this.config.onStage?.("finish-gif-container");
			const blob = await this.encoder.finish();

			return { success: true, blob };
		} catch (error) {
			console.error("GIF Export error:", error);
			return {
				success: false,
				error: error instanceof Error ? error.message : String(error),
			};
		} finally {
			this.cleanup();
		}
	}

	private reportProgress(currentFrame: number, totalFrames: number) {
		const nowMs = this.getNowMs();
		const elapsedSeconds = Math.max((nowMs - this.exportStartTimeMs) / 1000, 0.001);
		const averageRenderFps = currentFrame / elapsedSeconds;
		const sampleElapsedMs = Math.max(nowMs - this.progressSampleStartTimeMs, 1);
		const sampleFrameDelta = Math.max(currentFrame - this.progressSampleStartFrame, 0);
		const renderFps = (sampleFrameDelta * 1000) / sampleElapsedMs;
		const remainingFrames = Math.max(totalFrames - currentFrame, 0);
		const estimatedTimeRemaining =
			averageRenderFps > 0 && remainingFrames > 0
				? remainingFrames / averageRenderFps
				: Number.POSITIVE_INFINITY;
		this.lastRenderFps = renderFps;

		if (sampleElapsedMs >= PROGRESS_SAMPLE_WINDOW_MS) {
			this.progressSampleStartTimeMs = nowMs;
			this.progressSampleStartFrame = currentFrame;
		}

		if (this.config.onProgress) {
			this.config.onProgress({
				currentFrame,
				totalFrames,
				percentage: totalFrames > 0 ? Math.min(95, (currentFrame / totalFrames) * 95) : 0,
				estimatedTimeRemaining,
				renderFps,
			});
		}
	}

	private getNowMs(): number {
		return typeof performance !== "undefined" ? performance.now() : Date.now();
	}

	cancel(): void {
		this.cancelled = true;
		if (this.streamingDecoder) {
			this.streamingDecoder.cancel();
		}
		this.renderer?.cancelPendingMedia();
		this.encoder?.abort();
		// Cleanup belongs to export() finally, after any in-flight render settles.
	}

	private cleanup(): void {
		if (this.streamingDecoder) {
			try {
				this.streamingDecoder.destroy();
			} catch (e) {
				console.warn("Error destroying streaming decoder:", e);
			}
			this.streamingDecoder = null;
		}

		if (this.renderer) {
			try {
				this.renderer.destroy();
			} catch (e) {
				console.warn("Error destroying renderer:", e);
			}
			this.renderer = null;
		}

		this.encoder?.abort();
		this.encoder = null;
	}
}
