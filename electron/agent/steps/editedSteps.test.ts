import { describe, expect, it, vi } from "vitest";
import type { AgentStepsFile } from "../../../src/shared/agentSteps";
import type { EditedSteps } from "../../../src/shared/editedSteps";
import { findEditedSteps } from "./editedSteps";

const file: AgentStepsFile = {
	version: 2,
	steps: [{ id: "a", action: "click", startMs: 1000, endMs: 1100 }],
};
const other: EditedSteps = { shown: { z: null }, isPreparing: false };
const preparing: EditedSteps = {
	shown: { a: { startMs: 1000, endMs: 1100 } },
	isPreparing: true,
};
const ready: EditedSteps = { shown: { a: { startMs: 400, endMs: 500 } }, isPreparing: false };

/** The editor gives these answers, one after the other, and the last one from then on. */
function editor(...answers: (EditedSteps | null)[]) {
	return vi.fn(async () => (answers.length > 1 ? answers.shift() : answers[0]) ?? null);
}
const quick = { openingMs: 200, preparingMs: 400, pauseMs: 5 };

describe("the times in the edited video", () => {
	it("come after the editor has opened the recording and cut it", async () => {
		const ask = editor(null, other, preparing, preparing, ready);
		expect(await findEditedSteps(file, { ask, isOpening: true, ...quick })).toBe(ready);
		expect(ask).toHaveBeenCalledTimes(5);
	});

	it("aren't waited for when another recording is open", async () => {
		const ask = editor(other);
		expect(await findEditedSteps(file, { ask, isOpening: false, ...quick })).toBeNull();
		expect(ask).toHaveBeenCalledOnce();
	});

	it("aren't waited for forever", async () => {
		const never = editor(null);
		expect(await findEditedSteps(file, { ask: never, isOpening: true, ...quick })).toBeNull();
		const slow = editor(preparing);
		expect(await findEditedSteps(file, { ask: slow, isOpening: true, ...quick })).toBe(
			preparing,
		);
	});

	it("are unknown when the window doesn't answer", async () => {
		const ask = vi.fn(async () => {
			throw new Error("The window didn't answer.");
		});
		expect(await findEditedSteps(file, { ask, isOpening: false, ...quick })).toBeNull();
	});
});
