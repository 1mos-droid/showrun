import { expect, it } from "vitest";
import { createTakeClock } from "./takeClock";

it("stands still while the recording is paused", async () => {
	let ms = 1000;
	const events = new Map<number, () => void>();
	const clock = createTakeClock(new AbortController().signal, {
		now: () => ms,
		wait: async (waitMs) => {
			ms += waitMs;
			for (const [at, happen] of events)
				if (at <= ms) {
					events.delete(at);
					happen();
				}
		},
	});
	await clock.wait(50);
	expect(clock.now()).toBe(1050);

	// Paused from 1100 to 1800: a wait of 200 ms ends 700 ms later.
	clock.hold(false);
	await clock.wait(50);
	clock.hold(true);
	clock.hold(true);
	events.set(1800, () => clock.hold(false));
	await clock.wait(200);
	expect(clock.now()).toBe(1300);
	expect(ms).toBe(2000);
});
