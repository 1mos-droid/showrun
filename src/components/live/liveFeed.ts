import { applyDefaultCursorShape } from "@/components/video-editor/videoPlayback/cursorShapeOverride";
import type { FrameRenderer } from "@/lib/exporter/modernFrameRenderer";
import type { FrameRenderConfig } from "@/lib/exporter/modernFrameTypes";
import { LIVE_FPS, type LivePoint } from "@/shared/live";
import type { LiveLook } from "./liveLook";
import { LivePointer } from "./livePointer";

const DRAW_EVERY_MS = 1000 / LIVE_FPS;
/** How long the pointer and the camera take to come to rest after something happened. */
const SETTLE_MS = 1500;

/**
 * Something shared, drawn with Showrun's look while it happens.
 *
 * It only draws when there is something new, on a timer of its own: the pointer
 * moves on while the shared window stands still, and what the browser does with
 * a window that nobody sees doesn't matter.
 */
export class LiveFeed {
	private readonly pointer: LivePointer;
	/** The newest picture of what is shared. Its memory has to be given back. */
	private frame: VideoFrame | null = null;
	private frames: ReadableStreamDefaultReader<VideoFrame> | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private isDrawing = false;
	private isWanted = false;
	private isClosed = false;
	private isHeld = false;
	private busyUntilMs = 0;
	private lastDrawMs = Number.NEGATIVE_INFINITY;
	/** Pictures that a newer one replaces, to give back once nothing draws them. */
	private readonly old: VideoFrame[] = [];

	/** Told the size of the first picture of what is shared. */
	onFirstFrame: ((size: { width: number; height: number }) => void) | undefined;
	/** Nothing is shared any more, for example because its window was closed. */
	onEnd: (() => void) | undefined;
	/** Told after every drawing, with how long it took. */
	onDraw: ((canvas: HTMLCanvasElement, tookMs: number) => void) | undefined;
	/** Drawing failed. It is tried again with the next picture. */
	onError: ((error: unknown) => void) | undefined;

	private constructor(
		private readonly renderer: FrameRenderer,
		private readonly config: FrameRenderConfig & LiveLook,
		private readonly startedAtMs: number,
	) {
		this.pointer = new LivePointer(startedAtMs);
	}

	static async open(look: LiveLook): Promise<LiveFeed> {
		const { FrameRenderer } = await import("@/lib/exporter/modernFrameRenderer");
		const { width, height } = look;
		const config = {
			...look,
			videoWidth: width,
			videoHeight: height,
			// The renderer makes a pointer only if it is told of one before it starts.
			cursorTelemetry: new LivePointer(0).at(0),
		};
		const renderer = new FrameRenderer(config);
		try {
			await renderer.initialize();
		} catch (error) {
			renderer.destroy();
			throw error;
		}
		const feed = new LiveFeed(renderer, config, Date.now());
		feed.draw();
		return feed;
	}

	/** Milliseconds since the feed began: the time that zooms and blur boxes go by. */
	get timeMs() {
		return Date.now() - this.startedAtMs;
	}

	get canvas(): HTMLCanvasElement {
		return this.renderer.getCanvas();
	}

	/** Shows this from now on, or only the background when nothing is shared. */
	show(track: MediaStreamTrack | null) {
		void this.frames?.cancel().catch(() => undefined);
		this.frames = undefined;
		this.pointer.clear();
		this.takeFrame(null);
		if (track) void this.follow(track);
	}

	addPoints(points: readonly LivePoint[]) {
		this.pointer.add(points);
		const { cursorIdleHide } = this.config;
		// The pointer fades away once it has rested for a while.
		const fadesMs = cursorIdleHide?.enabled
			? cursorIdleHide.fadeDelayMs + cursorIdleHide.fadeDurationMs + DRAW_EVERY_MS * 2
			: 0;
		this.keepDrawing(Math.max(SETTLE_MS, fadesMs));
	}

	/** Something moves by itself for that long, such as the camera. */
	keepDrawing(forMs: number) {
		this.busyUntilMs = Math.max(this.busyUntilMs, Date.now() + forMs);
		this.draw();
	}

	/** Changes how it looks. */
	change(
		look: Partial<
			Pick<
				FrameRenderConfig,
				"zoomRegions" | "annotationRegions" | "padding" | "borderRadius"
			>
		>,
	) {
		Object.assign(this.config, look);
		if ("padding" in look || "borderRadius" in look) this.renderer.geometry.layoutCache = null;
		this.keepDrawing(SETTLE_MS);
	}

	/** Leaves the picture as it is until it is let go again. */
	hold(isHeld: boolean) {
		this.isHeld = isHeld;
		if (!isHeld) this.keepDrawing(SETTLE_MS);
	}

	/** Where a place in what is shared is in the picture, in its pixels. Both go from the top left. */
	placeOf({ x, y }: { x: number; y: number }) {
		const sprite = this.renderer.scene.videoSprite;
		if (!sprite) return null;
		const { width, height } = sprite.texture;
		return sprite.toGlobal({ x: x * width, y: y * height });
	}

	close() {
		if (this.isClosed) return;
		this.isClosed = true;
		clearTimeout(this.timer);
		void this.frames?.cancel().catch(() => undefined);
		this.takeFrame(null);
		if (!this.isDrawing) this.dispose();
	}

	private async follow(track: MediaStreamTrack) {
		// Only the newest picture counts. A slow computer skips the others.
		const processor = new MediaStreamTrackProcessor({
			track: track as MediaStreamVideoTrack,
			maxBufferSize: 1,
		});
		const frames = processor.readable.getReader();
		this.frames = frames;
		let isFirst = true;
		try {
			for (;;) {
				const { done, value } = await frames.read();
				if (this.frames !== frames || this.isClosed) {
					value?.close();
					return;
				}
				if (done) break;
				if (!value) continue;
				this.takeFrame(value);
				if (isFirst)
					this.onFirstFrame?.({ width: value.displayWidth, height: value.displayHeight });
				isFirst = false;
			}
		} catch (error) {
			if (this.frames !== frames || this.isClosed) return;
			this.onError?.(error);
		}
		this.frames = undefined;
		this.takeFrame(null);
		this.onEnd?.();
	}

	private takeFrame(frame: VideoFrame | null) {
		if (this.frame) this.old.push(this.frame);
		this.frame = frame;
		if (!this.isDrawing) this.giveBack();
		this.draw();
	}

	private giveBack() {
		for (const frame of this.old.splice(0)) frame.close();
	}

	/** Draws as soon as the last drawing is long enough ago. */
	private draw() {
		this.isWanted = true;
		if (this.isDrawing || this.isHeld || this.isClosed || this.timer !== undefined) return;
		const waitMs = this.lastDrawMs + DRAW_EVERY_MS - performance.now();
		this.timer = setTimeout(() => void this.drawNow(), Math.max(0, waitMs));
	}

	private async drawNow() {
		this.timer = undefined;
		if (this.isClosed || this.isHeld) return;
		this.isWanted = false;
		this.isDrawing = true;
		this.lastDrawMs = performance.now();
		const { frame, config, renderer } = this;
		try {
			if (frame) this.fit(frame);
			const { timeMs } = this;
			config.cursorTelemetry = applyDefaultCursorShape(
				this.pointer.at(timeMs),
				config.alwaysUsePointerCursor,
			);
			await renderer.renderFrame(
				frame,
				timeMs * 1000,
				timeMs * 1000,
				undefined,
				timeMs * 1000,
			);
			this.onDraw?.(renderer.getCanvas(), performance.now() - this.lastDrawMs);
		} catch (error) {
			if (!this.isClosed) this.onError?.(error);
		}
		this.isDrawing = false;
		this.giveBack();
		if (this.isClosed) return this.dispose();
		if (this.isWanted || Date.now() < this.busyUntilMs) this.draw();
	}

	/** A shared window can change its size at any time. */
	private fit({ displayWidth, displayHeight }: VideoFrame) {
		const { config, renderer } = this;
		if (config.videoWidth === displayWidth && config.videoHeight === displayHeight) return;
		config.videoWidth = displayWidth;
		config.videoHeight = displayHeight;
		renderer.geometry.layoutCache = null;
	}

	private dispose() {
		this.giveBack();
		this.renderer.destroy();
	}
}
