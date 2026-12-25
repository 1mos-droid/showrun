import { blurAreas } from "@/components/video-editor/annotations/blurredAreas";
import { applyDefaultCursorShape } from "@/components/video-editor/videoPlayback/cursorShapeOverride";
import type { FrameRenderer } from "@/lib/exporter/modernFrameRenderer";
import type { FrameRenderConfig } from "@/lib/exporter/modernFrameTypes";
import { LIVE_FPS, type LivePoint } from "@/shared/live";
import { LateFrames } from "./lateFrames";
import { areaIn, type LiveArea, type LiveBox } from "./liveBoxes";
import type { LiveLook } from "./liveLook";
import { LivePointer } from "./livePointer";
import { LiveZoom } from "./liveZoom";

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
	private readonly zoom: LiveZoom;
	/** How long the camera takes to come close in the editor. */
	private readonly editorZoomInMs: number;
	/** The picture of what is shared that is shown now. Its memory has to be given back. */
	private frame: VideoFrame | null = null;
	private frames: ReadableStreamDefaultReader<VideoFrame> | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private isDrawing = false;
	private isWanted = false;
	private isClosed = false;
	private isHeld = false;
	private isResting = false;
	private boxes: readonly LiveBox[] = [];
	private busyUntilMs = 0;
	private reader: OffscreenCanvasRenderingContext2D | null = null;
	private lastDrawMs = Number.NEGATIVE_INFINITY;
	/** Pictures that a newer one replaces, to give back once nothing draws them. */
	private readonly old: VideoFrame[] = [];
	/** How much later everything is shown. */
	delayMs = 0;
	/** What waits until its moment comes, if everything is shown a little late. */
	private readonly late = new LateFrames();
	/** The moment that was drawn last. */
	private shownMs = 0;
	/** Nothing from before this moment may be shown any more. */
	private shownFromMs = 0;

	/** Told the size of the first picture of what is shared. */
	onFirstFrame: ((size: { width: number; height: number }) => void) | undefined;
	/** Nothing is shared any more, for example because its window was closed. */
	onEnd: (() => void) | undefined;
	/** Told after every drawing, with how long it took. */
	onDraw: ((canvas: HTMLCanvasElement, tookMs: number, isRepeat: boolean) => void) | undefined;
	/** Someone zoomed in with the shortcut. */
	onZoomIn: (() => void) | undefined;
	/** What is blurred now: it is another part once the shared window changes its size. */
	onBlur: ((areas: readonly LiveArea[]) => void) | undefined;
	/** Drawing failed. It is tried again with the next picture. */
	onError: ((error: unknown) => void) | undefined;

	private constructor(
		private readonly renderer: FrameRenderer,
		private readonly config: FrameRenderConfig & LiveLook,
		private readonly startedAtMs: number,
	) {
		this.pointer = new LivePointer(startedAtMs);
		this.editorZoomInMs = config.zoomInDurationMs;
		this.zoom = new LiveZoom({
			zoomInDurationMs: this.zoomInMs,
			zoomOutDurationMs: config.zoomOutDurationMs,
			leadMs: 0,
			zoomsOnClick: config.zoomsOnClick,
		});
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

	/** Milliseconds since the feed began. */
	private get nowMs() {
		return Date.now() - this.startedAtMs;
	}

	/** The camera can't set off before a click that nobody knows of yet, so it is quicker instead. */
	private get zoomInMs() {
		return this.delayMs ? this.editorZoomInMs : this.editorZoomInMs / 2;
	}

	get canvas(): HTMLCanvasElement {
		return this.renderer.getCanvas();
	}

	/** Shows this from now on, or only the background when nothing is shared. */
	show(track: MediaStreamTrack | null) {
		void this.frames?.cancel().catch(() => undefined);
		this.frames = undefined;
		this.pointer.clear();
		this.zoom.clear();
		this.late.clear();
		this.takeFrame(null);
		if (track) void this.follow(track);
	}

	addPoints(points: readonly LivePoint[]) {
		this.pointer.add(points);
		// What someone does while the picture stands still is nobody's business.
		if (!this.isHeld && !this.isResting)
			for (const { atMs, ...point } of points)
				if (this.zoom.add({ ...point, timeMs: atMs - this.startedAtMs })) this.onZoomIn?.();
		const { cursorIdleHide } = this.config;
		// The pointer fades away once it has rested for a while.
		const fadesMs = cursorIdleHide?.enabled
			? cursorIdleHide.fadeDelayMs + cursorIdleHide.fadeDurationMs + DRAW_EVERY_MS * 2
			: 0;
		this.keepDrawing(Math.max(SETTLE_MS, fadesMs));
	}

	/** Draws once more, even if it looks the same. */
	drawAgain() {
		this.renderer.unchanged.drawNext();
		this.keepDrawing(0);
	}

	/** Something moves by itself for that long, such as the camera. */
	keepDrawing(forMs: number) {
		this.busyUntilMs = Math.max(this.busyUntilMs, Date.now() + this.delayMs + forMs);
		this.draw();
	}

	/** Changes how it looks. */
	change(look: Partial<Pick<FrameRenderConfig, "padding" | "borderRadius" | "showCursor">>) {
		Object.assign(this.config, look);
		if ("showCursor" in look) this.renderer.unchanged.drawNext();
		if ("padding" in look || "borderRadius" in look) this.renderer.geometry.layoutCache = null;
		this.keepDrawing(SETTLE_MS);
	}

	/** Nobody can read what is in these boxes. */
	blur(boxes: readonly LiveBox[]) {
		this.boxes = boxes;
		this.placeBoxes();
		this.keepDrawing(0);
	}

	/** Keeps the camera away, so that everything stays where it is while someone draws boxes. */
	restCamera(isResting: boolean) {
		this.isResting = isResting;
		if (isResting) this.zoom.clear();
		this.keepDrawing(0);
	}

	/** How large the picture of what is shared is. */
	get size() {
		return { width: this.config.videoWidth, height: this.config.videoHeight };
	}

	/** Leaves the picture as it is until it is let go again. */
	hold(isHeld: boolean) {
		if (isHeld === this.isHeld) return;
		this.isHeld = isHeld;
		if (isHeld) return;
		this.shownFromMs = this.nowMs;
		this.zoom.goOn(this.shownFromMs);
		this.keepDrawing(SETTLE_MS);
	}

	/** Shows everything that much later. The camera then knows of a click before it is seen. */
	delay(delayMs: number) {
		if (delayMs === this.delayMs) return;
		this.delayMs = delayMs;
		this.zoom.change({ zoomInDurationMs: this.zoomInMs, leadMs: delayMs });
		if (!delayMs) this.showLate(Number.POSITIVE_INFINITY);
		this.keepDrawing(SETTLE_MS);
	}

	/** Where the pointer is in what is shared, in its pixels. */
	get pointerPlace() {
		const { width, height } = this.size;
		const place = this.frame && this.pointer.place;
		return place && { x: place.cx * width, y: place.cy * height };
	}

	/** The colors in a part of what is shared, as it came and without Showrun's look. */
	read({ x, y, width, height }: { x: number; y: number; width: number; height: number }) {
		if (!this.frame) return null;
		this.reader ??= new OffscreenCanvas(width, height).getContext("2d", {
			willReadFrequently: true,
		});
		if (!this.reader) return null;
		this.reader.clearRect(0, 0, width, height);
		this.reader.drawImage(this.frame, x, y, width, height, 0, 0, width, height);
		return this.reader.getImageData(0, 0, width, height).data;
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
		this.late.clear();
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
				const size = { width: value.displayWidth, height: value.displayHeight };
				if (this.delayMs) await this.keepForLater(value);
				else this.takeFrame(value);
				if (this.frames !== frames || this.isClosed) return;
				if (isFirst) this.onFirstFrame?.(size);
				isFirst = false;
			}
		} catch (error) {
			if (this.frames !== frames || this.isClosed) return;
			this.onError?.(error);
		}
		this.frames = undefined;
		this.late.clear();
		this.takeFrame(null);
		this.onEnd?.();
	}

	private async keepForLater(frame: VideoFrame) {
		await this.late.add(frame, this.nowMs);
		// The delay can have ended in the meantime.
		if (!this.delayMs) this.showLate(Number.POSITIVE_INFINITY);
		this.keepDrawing(DRAW_EVERY_MS * 2);
	}

	private showLate(untilMs: number) {
		const frame = this.late.take(untilMs);
		if (frame) this.setFrame(frame);
	}

	private takeFrame(frame: VideoFrame | null) {
		this.setFrame(frame);
		this.draw();
	}

	private setFrame(frame: VideoFrame | null) {
		if (this.frame) this.old.push(this.frame);
		this.frame = frame;
		if (!this.isDrawing) this.giveBack();
	}

	private giveBack() {
		for (const frame of this.old.splice(0)) frame.close();
	}

	/** Draws as soon as the last drawing is long enough ago. */
	private draw() {
		this.isWanted = true;
		if (this.isDrawing || this.isHeld || this.isClosed || this.timer !== undefined) return;
		const waitMs = Math.max(
			0,
			this.lastDrawMs + DRAW_EVERY_MS - performance.now(),
			// With a new delay, the picture stands still until its time comes.
			Math.max(this.shownFromMs, this.shownMs) + this.delayMs - this.nowMs,
		);
		this.timer = setTimeout(() => void this.drawNow(), waitMs);
	}

	private async drawNow() {
		this.timer = undefined;
		if (this.isClosed || this.isHeld) return;
		const momentMs = this.nowMs - this.delayMs;
		if (momentMs < this.shownFromMs) return this.draw();
		this.shownMs = Math.max(this.shownMs, momentMs);
		this.showLate(this.shownMs);
		this.isWanted = false;
		this.isDrawing = true;
		this.lastDrawMs = performance.now();
		const { frame, config, renderer, shownMs: timeMs } = this;
		try {
			if (frame) this.fit(frame);
			config.zoomInDurationMs = this.zoomInMs;
			config.zoomRegions = this.zoom.at(timeMs);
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
			this.onDraw?.(
				renderer.getCanvas(),
				performance.now() - this.lastDrawMs,
				Boolean(renderer.isRepeat),
			);
		} catch (error) {
			if (!this.isClosed) this.onError?.(error);
		}
		this.isDrawing = false;
		this.giveBack();
		if (this.isClosed) return this.dispose();
		// The camera goes back on its own, without anything new from outside.
		if (this.isWanted || this.zoom.isOn || Date.now() < this.busyUntilMs) this.draw();
	}

	/** A shared window can change its size at any time. */
	private fit({ displayWidth, displayHeight }: VideoFrame) {
		const { config, renderer } = this;
		if (config.videoWidth === displayWidth && config.videoHeight === displayHeight) return;
		config.videoWidth = displayWidth;
		config.videoHeight = displayHeight;
		renderer.geometry.layoutCache = null;
		this.placeBoxes();
	}

	private placeBoxes() {
		const areas = this.boxes.map((box) => areaIn(box, this.size));
		// The editor's renderer blurs before it draws anything else, but only what ends.
		this.config.annotationRegions = blurAreas(areas, Number.MAX_SAFE_INTEGER);
		this.onBlur?.(areas);
	}

	private dispose() {
		this.giveBack();
		this.renderer.destroy();
	}
}
