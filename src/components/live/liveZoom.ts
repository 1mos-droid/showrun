import {
	DEFAULT_AUTO_ZOOM_DEPTH,
	type ZoomFocus,
	type ZoomRegion,
} from "@/components/video-editor/types";
import { isCursorPress } from "@/components/video-editor/videoPlayback/cursorPress";
import {
	computeRegionStrength,
	getZoomRegionTiming,
} from "@/components/video-editor/videoPlayback/zoomRegionUtils";
import type { LivePoint } from "@/shared/live";

/** So long after the last click it zooms out. */
export const REST_MS = 2000;
/** A button that stays down is a drag. The news that it came up can get lost, though. */
const DRAG_REST_MS = 15_000;
/** The hand on the mouse never rests completely. */
const LEAST_MOVE = 0.01;

export type LiveZoomPace = {
	zoomInDurationMs: number;
	zoomOutDurationMs: number;
	/** The camera sets off this long before a click, which only a late picture can. */
	leadMs: number;
	/** Whether a click zooms in, and not only the shortcut. */
	zoomsOnClick: boolean;
};

/** An event of the pointer, on the clock of the picture. */
export type ZoomPoint = Omit<LivePoint, "atMs"> & { timeMs: number };

/**
 * Decides while it happens what the editor finds out afterwards: when the camera
 * goes closer, and when it goes back. There is one zoom at most, whose end moves
 * on with every click. Everything else, such as how the camera follows the
 * pointer, is what it does for a zoom in the editor.
 */
export class LiveZoom {
	private region: ZoomRegion | null = null;
	private count = 0;
	private byShortcut = false;
	private readonly held = new Set<number>();
	private restsAt: ZoomFocus = { cx: 0.5, cy: 0.5 };
	/** The moment of the last picture. What was shown can't be changed any more. */
	private shownMs = 0;

	constructor(private pace: LiveZoomPace) {}

	/** The zoom for the picture of this moment. */
	at(timeMs: number): ZoomRegion[] {
		this.shownMs = Math.max(this.shownMs, timeMs);
		if (this.region && this.region.endMs <= this.shownMs) this.region = null;
		return this.region ? [this.region] : [];
	}

	/** The camera isn't all the way back yet. */
	get isOn() {
		return this.region !== null;
	}

	change(pace: Partial<LiveZoomPace>) {
		this.pace = { ...this.pace, ...pace };
	}

	/** True when someone zoomed in with the shortcut. */
	add(point: ZoomPoint): boolean {
		if (point.interactionType !== "manual-zoom") {
			this.addPointer(point);
			return false;
		}
		const { isIn } = this;
		if (isIn) this.goOut(point.timeMs);
		else this.goIn(point.timeMs, { cx: point.cx, cy: point.cy }, true);
		return !isIn;
	}

	private addPointer(point: ZoomPoint) {
		const { timeMs, cx, cy } = point;
		if (isCursorPress(point)) {
			if (point.mouseButton) this.held.add(point.mouseButton);
			this.restsAt = { cx, cy };
			if (this.isIn) this.stay(timeMs);
			else if (this.pace.zoomsOnClick) this.goIn(timeMs, { cx, cy }, false);
			return;
		}
		if (point.interactionType === "mouseup") {
			if (point.mouseButton) this.held.delete(point.mouseButton);
			else this.held.clear();
			if (this.isIn) this.stay(timeMs);
			return;
		}
		const distance = Math.hypot(cx - this.restsAt.cx, cy - this.restsAt.cy);
		if (distance < LEAST_MOVE) return;
		this.restsAt = { cx, cy };
		// With the shortcut someone shows something, often with the pointer alone.
		if (this.isIn && (this.byShortcut || this.held.size > 0)) this.stay(timeMs);
	}

	/** The picture stood still for a while, and goes on at this moment. */
	goOn(timeMs: number) {
		this.held.clear();
		if (this.isIn) this.stay(timeMs);
	}

	clear() {
		this.region = null;
		this.held.clear();
	}

	/** It is close, or on its way there. */
	private get isIn() {
		const { region } = this;
		return (
			region !== null && this.shownMs < getZoomRegionTiming(region, this.pace).zoomOutStart
		);
	}

	private goIn(timeMs: number, focus: ZoomFocus, byShortcut: boolean) {
		const { region, shownMs, pace } = this;
		const strength = region ? computeRegionStrength(region, shownMs, pace) : 0;
		this.byShortcut = byShortcut;
		this.region = {
			id: `live-${++this.count}`,
			// On its way back, the camera turns around where it is.
			startMs:
				strength > 0
					? shownMs - this.timeUntil(strength)
					: Math.max(shownMs, timeMs - pace.leadMs),
			endMs: Number.MAX_SAFE_INTEGER,
			depth: DEFAULT_AUTO_ZOOM_DEPTH,
			focus,
			focusSpace: "source",
			mode: "auto",
		};
		this.stay(timeMs);
	}

	private stay(timeMs: number) {
		this.goOut(timeMs + this.pace.leadMs + (this.held.size > 0 ? DRAG_REST_MS : REST_MS));
	}

	private goOut(timeMs: number) {
		if (!this.region) return;
		const startMs = Math.max(this.shownMs, timeMs - this.pace.leadMs);
		const wayBackMs = -getZoomRegionTiming({ startMs: 0, endMs: 0 }, this.pace).zoomOutStart;
		this.region = { ...this.region, endMs: startMs + wayBackMs };
	}

	/** How long zooming in takes to come this close. */
	private timeUntil(strength: number) {
		const region = { startMs: 0, endMs: Number.MAX_SAFE_INTEGER };
		let from = 0;
		let to = getZoomRegionTiming(region, this.pace).zoomInEnd;
		for (let step = 0; step < 24; step++) {
			const middle = (from + to) / 2;
			if (computeRegionStrength(region, middle, this.pace) < strength) from = middle;
			else to = middle;
		}
		return to;
	}
}
