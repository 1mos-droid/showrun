import { describe, expect, it, vi } from "vitest";
import {
	describeStepsResult,
	MAX_STEPS,
	runSteps,
	type StepActions,
	stepSchema,
} from "./stepRunner";

function fakeActions(): StepActions & { log: string[] } {
	const log: string[] = [];
	return {
		log,
		move: async (at) => void log.push(`move ${at.x},${at.y}`),
		click: async (at, button, count) =>
			void log.push(`click ${at ? `${at.x},${at.y}` : "here"} ${button} ×${count}`),
		drag: async (from, to) => void log.push(`drag ${from.x},${from.y} ${to.x},${to.y}`),
		scroll: async (_at, dx, dy) => void log.push(`scroll ${dx} ${dy}`),
		type: async (text) => void log.push(`type ${text}`),
		keys: async (chord) => void log.push(`keys ${chord}`),
		wait: async (ms) => void log.push(`wait ${ms}`),
		locateText: async (text, nth) => {
			if (text === "Missing") throw new Error('Could not find "Missing"');
			return { x: 100, y: 20 * nth, label: text };
		},
		focusWindow: async (address) => void log.push(`focus ${address}`),
		chapter: (title) => log.push(`chapter ${title}`) > 0,
	};
}

describe("runSteps", () => {
	it("runs a whole demo in order from one call", async () => {
		const actions = fakeActions();
		const result = await runSteps(
			[
				{ do: "focus_window", window: "0xabc" },
				{ do: "click_text", text: "Search" },
				{ do: "type", text: "showrun" },
				{ do: "keys", keys: "enter" },
				{ do: "wait", ms: 800 },
				{ do: "scroll", dy: 3 },
				{ do: "double_click", x: 10, y: 20 },
				{ do: "right_click" },
				{ do: "drag", x: 1, y: 2, to_x: 3, to_y: 4 },
			],
			actions,
		);
		expect(result.failed).toBeUndefined();
		expect(actions.log).toEqual([
			"focus 0xabc",
			"click 100,20 left ×1",
			"type showrun",
			"keys enter",
			"wait 800",
			"scroll 0 3",
			"click 10,20 left ×2",
			"click here right ×1",
			"drag 1,2 3,4",
		]);
		expect(describeStepsResult(result)).toContain('2. clicked "Search" at (100, 20)');
	});

	it("stops at the first failure and says which step", async () => {
		const actions = fakeActions();
		const result = await runSteps(
			[
				{ do: "keys", keys: "ctrl+l" },
				{ do: "click_text", text: "Missing" },
				{ do: "type", text: "never typed" },
			],
			actions,
		);
		expect(result).toEqual({
			done: ["pressed ctrl+l"],
			failed: { step: 2, message: 'Could not find "Missing"' },
		});
		expect(actions.log).toEqual(["keys ctrl+l"]);
		expect(describeStepsResult(result)).toContain("Later steps did not run");
	});

	it("explains missing fields instead of guessing", async () => {
		for (const [step, message] of [
			[{ do: "move" }, '"move" needs x and y'],
			[{ do: "click", x: 3 }, "Give both x and y, or neither"],
			[{ do: "drag", x: 1, y: 1 }, '"drag" needs to_x and to_y'],
			[{ do: "type" }, '"type" needs text'],
			[{ do: "scroll" }, '"scroll" needs dy or dx'],
			[{ do: "click_text", text: " " }, '"click_text" needs text'],
		] as const) {
			const result = await runSteps([step], fakeActions());
			expect(result.failed?.message).toBe(message);
		}
	});

	it("caps waits and the number of steps", async () => {
		const actions = fakeActions();
		await runSteps([{ do: "wait" }], actions);
		expect(actions.log).toEqual(["wait 500"]);
		const many = Array.from({ length: MAX_STEPS + 1 }, () => ({ do: "wait" as const, ms: 1 }));
		const wait = vi.fn();
		expect((await runSteps(many, { ...actions, wait })).failed?.step).toBe(0);
		expect(wait).not.toHaveBeenCalled();
		expect(stepSchema.safeParse({ do: "wait", ms: 60_000 }).success).toBe(false);
		expect(stepSchema.safeParse({ do: "launch_rockets" }).success).toBe(false);
	});
});
