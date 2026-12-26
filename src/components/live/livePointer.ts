import type { CursorTelemetryPoint } from "@/components/video-editor/types";
import type { LivePoint } from "@/shared/live";

/** Longer than people hold a button down. */
const KEEP_MS = 20_000;

/**
 * What the pointer did lately, for a renderer made for recordings. That one goes
 * through the whole list for every picture, and an hour of it would be too much.
 */
export class LivePointer {
	private points: CursorTelemetryPoint[] = [];
	private isVisible = false;

	/** @param originMs When the live picture began, on the computer's clock. */
	constructor(private readonly originMs: number) {}

	add(points: readonly LivePoint[]) {
		for (const { atMs, interactionType, ...place } of points) {
			// The renderer zooms by itself, so a mark of the shortcut means nothing here.
			if (interactionType === "manual-zoom") continue;
			this.isVisible = place.cursorVisible ?? this.isVisible;
			this.points.push({
				...place,
				interactionType,
				cursorVisible: this.isVisible,
				timeMs: atMs - this.originMs,
			});
		}
		// A click can be told a little after the movement that followed it.
		this.points.sort((one, other) => one.timeMs - other.timeMs);
		const last = this.last?.timeMs ?? 0;
		if (last - this.points[0]?.timeMs > KEEP_MS * 2)
			this.points = this.points.filter(({ timeMs }) => timeMs > last - KEEP_MS);
	}

	/** Forgets everything, for example when something else is shared. */
	clear() {
		this.points = [];
		this.isVisible = false;
	}

	private get last(): CursorTelemetryPoint | undefined {
		return this.points[this.points.length - 1];
	}

	/** Where the pointer is now, from 0 to 1. Null when it is outside, or nobody knows. */
	get place(): { cx: number; cy: number } | null {
		return (this.isVisible && this.last) || null;
	}

	/** What the renderer needs for this moment. The list is always a new one. */
	at(timeMs: number): CursorTelemetryPoint[] {
		const { last } = this;
		if (!last) return [{ timeMs, cx: 0.5, cy: 0.5, cursorVisible: false }];
		// Nothing is told while the pointer rests, but it does rest there.
		const { cx, cy, cursorType, cursorVisible } = last;
		const rest = {
			timeMs,
			cx,
			cy,
			cursorType,
			cursorVisible,
			interactionType: "move" as const,
		};
		return last.timeMs < timeMs ? [...this.points, rest] : [...this.points];
	}
}
