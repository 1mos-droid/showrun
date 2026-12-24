import { setTimeout as sleep } from "node:timers/promises";

/** The time that a recording counts: it stands still while someone has paused it. */
export function createTakeClock(
	signal: AbortSignal,
	time = {
		now: () => performance.now(),
		wait: (ms: number): Promise<unknown> => sleep(ms, undefined, { signal }),
	},
) {
	let heldMs = 0;
	let heldSince: number | null = null;
	const now = () => (heldSince ?? time.now()) - heldMs;
	return {
		now,
		/** Lets time stand still, or go on. */
		hold(isHeld: boolean) {
			if (isHeld) heldSince ??= time.now();
			else if (heldSince !== null) {
				heldMs += time.now() - heldSince;
				heldSince = null;
			}
		},
		async wait(ms: number) {
			const endMs = now() + ms;
			do await time.wait(heldSince === null ? Math.max(0, endMs - now()) : 100);
			while (now() < endMs - 0.5);
		},
	};
}
