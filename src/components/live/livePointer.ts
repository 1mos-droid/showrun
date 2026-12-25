import type { CursorTelemetryPoint } from "@/components/video-editor/types";
import {
	getCursorPressButton,
	isCursorPress,
} from "@/components/video-editor/videoPlayback/cursorPress";
import type { LivePoint } from "@/shared/live";

/** Longer than any effect of the pointer and its clicks needs. */
const KEEP_MS = 5000;
/** The list is cut in one go now and then, not for every picture. */
const SPARE_MS = 2000;

/**
 * What the pointer did in the last seconds, for a renderer made for recordings.
 * That one goes through the whole list whenever the list is new, and a live list
 * is new for every picture. An hour of it would be too much.
 */
export class LivePointer {
	private points: CursorTelemetryPoint[] = [];
	/** Whether the pointer ever came in or went out. */
	private isVisible: boolean | undefined;

	/** @param originMs When the live picture began, on the computer's clock. */
	constructor(private readonly originMs: number) {}

	add(points: readonly LivePoint[]) {
		for (const { atMs, interactionType, ...place } of points) {
			// The renderer zooms by itself, so a mark of the shortcut means nothing here.
			if (interactionType === "manual-zoom") continue;
			const point = { ...place, interactionType, timeMs: atMs - this.originMs };
			// A click can be told a little after the movement that followed it.
			let index = this.points.length;
			while (index > 0 && this.points[index - 1].timeMs > point.timeMs) index--;
			this.points.splice(index, 0, point);
		}
		const last = this.points[this.points.length - 1];
		if (last && last.timeMs - this.points[0].timeMs > KEEP_MS + SPARE_MS)
			this.forget(last.timeMs - KEEP_MS);
	}

	/** Forgets everything, for example when something else is shared. */
	clear() {
		this.points = [];
		this.isVisible = undefined;
	}

	/** Where the pointer is now, from 0 to 1. Null when it is outside, or nobody knows. */
	get place(): { cx: number; cy: number } | null {
		const last = this.points[this.points.length - 1];
		if (!last) return null;
		let isVisible = this.isVisible;
		for (const { cursorVisible } of this.points) isVisible = cursorVisible ?? isVisible;
		const isInside = [last.cx, last.cy].every((at) => at > 0 && at < 1);
		return isInside && isVisible !== false ? { cx: last.cx, cy: last.cy } : null;
	}

	/** What the renderer needs for this moment. The list is always a new one. */
	at(timeMs: number): CursorTelemetryPoint[] {
		const last = this.points[this.points.length - 1];
		if (!last) return [{ timeMs, cx: 0.5, cy: 0.5, cursorVisible: false }];
		// Nothing is told while the pointer rests, but it does rest there.
		return last.timeMs < timeMs
			? [
					...this.points,
					{
						timeMs,
						cx: last.cx,
						cy: last.cy,
						cursorType: last.cursorType,
						interactionType: "move",
					},
				]
			: [...this.points];
	}

	private forget(beforeMs: number) {
		// The last one before that says where the pointer was at the time.
		let first = 0;
		while (first + 1 < this.points.length && this.points[first + 1].timeMs <= beforeMs) first++;
		if (first === 0) return;
		const held = new Map<number, CursorTelemetryPoint>();
		for (const point of this.points.slice(0, first)) {
			this.isVisible = point.cursorVisible ?? this.isVisible;
			if (isCursorPress(point)) {
				held.delete(getCursorPressButton(point));
				held.set(getCursorPressButton(point), point);
			} else if (point.interactionType === "mouseup") {
				if (point.mouseButton) held.delete(point.mouseButton);
				else held.clear();
			}
		}
		const [oldest, ...newer] = this.points.slice(first);
		this.points = [
			// A button that is still down stays down.
			...[...held.values()].filter((press) => press.mouseButton),
			...(this.isVisible === undefined
				? [oldest]
				: [{ ...oldest, cursorVisible: oldest.cursorVisible ?? this.isVisible }]),
			...newer,
		];
	}
}
