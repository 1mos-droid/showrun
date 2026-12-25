import type { LivePoint } from "../../src/shared/live";
import {
	atCursorCaptureTime,
	getNormalizedCursorPoint,
	isPointerInCapture,
	listenToCursorSamples,
} from "../ipc/cursor/telemetry";
import { currentCursorVisualType } from "../ipc/state";

const LOOK_EVERY_MS = 16;

/**
 * Tells where the pointer is in what is shared, about 60 times a second while
 * it moves, and every click at once. Nothing is told while it rests. The rest
 * of the desktop isn't in the picture, so outside of it only that it left is told.
 */
export function followLivePointer(send: (points: LivePoint[]) => void) {
	let last: LivePoint | null = null;
	let isInside: boolean | undefined;
	let lookedAtMs = 0;

	const look = () => {
		const atMs = Date.now();
		const restedUntilMs = lookedAtMs;
		lookedAtMs = atMs;
		const place = isPointerInCapture() ? getNormalizedCursorPoint() : null;
		if (!place) {
			if (isInside === false) return;
			isInside = false;
			const { cx, cy } = last ?? { cx: 0.5, cy: 0.5 };
			send([{ atMs, cx, cy, cursorVisible: false }]);
			return;
		}
		const now: LivePoint = {
			atMs,
			...place,
			interactionType: "move",
			cursorType: currentCursorVisualType,
		};
		const before = last;
		last = now;
		if (!isInside || !before) {
			isInside = true;
			send([{ ...now, cursorVisible: true }]);
			return;
		}
		if (before.cx === now.cx && before.cy === now.cy && before.cursorType === now.cursorType) {
			last = before;
			return;
		}
		// It moves off now, and not since the last time that anything was told.
		send(
			restedUntilMs > before.atMs
				? [{ ...before, atMs: restedUntilMs, cursorVisible: undefined }, now]
				: [now],
		);
	};

	listenToCursorSamples(({ timeMs, interactionType, ...sample }) => {
		if (!interactionType || interactionType === "move") return;
		if (interactionType !== "mouseup") {
			// It can have come in since the last look.
			look();
			if (!isInside) return;
		}
		send([{ ...sample, interactionType, atMs: atCursorCaptureTime(timeMs) }]);
	});
	look();
	const timer = setInterval(look, LOOK_EVERY_MS);
	return {
		/** Where the pointer is, or was before it left, for the zoom key. */
		zoomPoint: (): LivePoint => ({
			atMs: Date.now(),
			cx: last?.cx ?? 0.5,
			cy: last?.cy ?? 0.5,
			interactionType: "manual-zoom",
		}),
		stop() {
			clearInterval(timer);
			listenToCursorSamples(null);
		},
	};
}
