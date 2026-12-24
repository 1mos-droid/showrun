import { describe, expect, it } from "vitest";
import { type AgentStep, type AgentStepsFile, readAgentSteps } from "../../../shared/agentSteps";
import { applyStepsChange, type TakeStepsChange } from "../../../shared/takeSteps";
import {
	addStep,
	changeStep,
	isChanged,
	isKeys,
	isUnfinished,
	missingIn,
	momentOf,
	moveStep,
	newStep,
	placeStep,
	planRows,
	putBack,
	removeStep,
	shownMs,
	stepAt,
} from "./plan";

const step = (id: string, startMs: number, more: Partial<AgentStep> = {}): AgentStep => ({
	id,
	action: "click",
	startMs,
	endMs: startMs + 400,
	at: { cx: 0.5, cy: 0.5 },
	label: id,
	...more,
});
const chapter = (id: string, startMs: number, note: string): AgentStep => ({
	id,
	action: "chapter",
	startMs,
	endMs: startMs,
	note,
});
const file: AgentStepsFile = {
	version: 2,
	steps: [
		chapter("one", 0, "Start"),
		step("a", 1000, { pressMs: 1200 }),
		step("b", 2000),
		chapter("two", 2900, "Finish"),
		step("c", 3000, { action: "wait", label: undefined, at: undefined }),
		step("d", 4000),
	],
};

/** Saves changes one after the other, as the main process does. */
const change = (...changes: ((file: AgentStepsFile) => TakeStepsChange)[]) =>
	changes.reduce((now, make) => {
		const saved = JSON.parse(JSON.stringify(applyStepsChange(now, make(now))));
		return readAgentSteps(saved) as AgentStepsFile;
	}, file);
const list = (now: AgentStepsFile) =>
	planRows(now)
		.map(
			({ step: { id }, state }) =>
				({ same: id, changed: `${id}*`, new: `+${id}`, removed: `-${id}` })[state],
		)
		.join(" ");
const inThisTake = (now: AgentStepsFile) => now.steps.map(({ id }) => id).join(" ");

describe("the plan for the next take", () => {
	it("is the same again until someone changes it", () => {
		expect(list(file)).toBe("one a b two c d");
		expect(isChanged(file)).toBe(false);
	});

	it("keeps a step that was taken out where it was, to be put back", () => {
		const without = change(
			(now) => removeStep(now, "b"),
			(now) => removeStep(now, "a"),
		);
		expect(list(without)).toBe("one -a -b two c d");
		expect(isChanged(without)).toBe(true);
		const one = readAgentSteps(applyStepsChange(without, putBack(without, "b")));
		expect(one && list(one)).toBe("one -a b two c d");
		const both = one && readAgentSteps(applyStepsChange(one, putBack(one, "a")));
		// The same as this take again, so there is nothing to save.
		expect(both).toEqual(file);
	});

	it("moves steps past each other and leaves this take alone", () => {
		const moved = change((now) => moveStep(now, "d", -1));
		expect(list(moved)).toBe("one a b two d c");
		expect(moved.steps).toEqual(file.steps);
		expect(isChanged(moved)).toBe(true);
		expect(
			isChanged(
				change(
					(now) => moveStep(now, "d", -1),
					(now) => moveStep(now, "d", 1),
				),
			),
		).toBe(false);
		expect(moveStep(file, "one", -1)).toEqual({});
		expect(moveStep(file, "d", 1)).toEqual({});
		expect(placeStep(file, file.steps[1], "a")).toEqual({});
	});

	it("changes a step, takes out what is undefined, and undoes that", () => {
		const changed = change((now) => changeStep(now, "a", { label: "Neu", at: undefined }));
		expect(list(changed)).toBe("one a* b two c d");
		expect(changed.next?.[1]).toEqual({ id: "a", action: "click", label: "Neu" });
		expect(changed.steps[1]).toEqual(file.steps[1]);
		const undone = readAgentSteps(applyStepsChange(changed, putBack(changed, "a")));
		expect(undone).toEqual(file);
		// Longer waiting is a change too.
		const wait = change((now) => changeStep(now, "c", { durationMs: 900 }));
		expect(list(wait)).toBe("one a b two c* d");
		expect(isChanged(change((now) => changeStep(now, "c", { durationMs: 400 })))).toBe(false);
	});

	it("adds a step that this take doesn't have", () => {
		const added = change((now) => placeStep(now, { ...newStep("wait"), id: "new" }, "c"));
		expect(list(added)).toBe("one a b two +new c d");
		expect(inThisTake(added)).toBe("one a b two c d");
		const removed = readAgentSteps(applyStepsChange(added, removeStep(added, "new")));
		expect(removed).toEqual(file);
	});
});

describe("a new step", () => {
	const wait = { ...newStep("wait"), id: "w" };
	it("comes right after another one, also after one that was taken out", () => {
		expect(list(change((now) => addStep(now, wait, "a")))).toBe("one a +w b two c d");
		expect(list(change((now) => addStep(now, wait, "d")))).toBe("one a b two c d +w");
		expect(list(change((now) => addStep(now, wait, null)))).toBe("+w one a b two c d");
		const without = change((now) => removeStep(now, "a"));
		const next = applyStepsChange(without, addStep(without, wait, "a")).next;
		expect(next?.map(({ id }) => id)).toEqual(["one", "w", "b", "two", "c", "d"]);
	});

	it("keeps the next take from starting until it is filled in", () => {
		expect(isUnfinished(file)).toBe(false);
		const added = change((now) => addStep(now, { ...newStep("click"), id: "x" }, "a"));
		expect(isUnfinished(added)).toBe(true);
		const placed = change(
			(now) => addStep(now, { ...newStep("click"), id: "x" }, "a"),
			(now) => changeStep(now, "x", { at: { cx: 0.1, cy: 0.2 }, seenMs: 700 }),
		);
		expect(isUnfinished(placed)).toBe(false);
		expect(momentOf(placed, "x", 9000)).toBe(700);
	});

	it("drags from somewhere to somewhere else", () => {
		const drag = { ...newStep("drag"), at: { cx: 0.1, cy: 0.2 } };
		expect(missingIn({ step: drag, state: "new" }, false)).toBe("place");
		const whole = { ...drag, to: { cx: 0.3, cy: 0.2 } };
		expect(missingIn({ step: whole, state: "new" }, false)).toBe(null);
	});
});

describe("the video", () => {
	// Two seconds are cut out, and the rest after that is twice as fast.
	const clips = [
		{ id: "1", startMs: 0, endMs: 1000, speed: 1, sourceStartMs: 0, sourceEndMs: 1000 },
		{ id: "2", startMs: 1000, endMs: 2000, speed: 2, sourceStartMs: 3000, sourceEndMs: 5000 },
	];
	it("shows a moment of the recording, or it was cut out", () => {
		expect([500, 1500, 3000, 4000, 5000].map((ms) => shownMs(ms, clips))).toEqual([
			500,
			null,
			1000,
			1500,
			null,
		]);
		expect(shownMs(1234, [])).toBe(1234);
	});

	it("is at the last step that began", () => {
		expect([0, 900, 970, 1999, 2950, 9999].map((ms) => stepAt(file, ms))).toEqual([
			null,
			null,
			"a",
			"b",
			"b",
			"d",
		]);
	});
});

describe("words", () => {
	it("change this take and the next one", () => {
		const noted = change(
			(now) => changeStep(now, "a", { note: " Opens the menu " }),
			(now) => changeStep(now, "two", { note: "The end" }),
		);
		expect(noted.steps[1].note).toBe("Opens the menu");
		expect(noted.steps[3].note).toBe("The end");
		expect(isChanged(noted)).toBe(false);
		const both = change(
			(now) => removeStep(now, "b"),
			(now) => changeStep(now, "a", { note: "Opens the menu" }),
			(now) => putBack(now, "b"),
			(now) => changeStep(now, "a", { label: "Neu" }),
			(now) => putBack(now, "a"),
		);
		expect(both.steps[1].note).toBe("Opens the menu");
		expect(isChanged(both)).toBe(false);
		const without = applyStepsChange(noted, changeStep(noted, "a", { note: "" }));
		expect(without.steps[1]).not.toHaveProperty("note");
	});

	it("make chapters in both takes", () => {
		const three = { ...newStep("chapter"), id: "three", note: "Middle" };
		const added = change((now) => placeStep(now, three, "b"));
		expect(inThisTake(added)).toBe("one a three b two c d");
		expect(added.steps[2]).toMatchObject({ startMs: 2000, note: "Middle" });
		expect(added.next).toBeUndefined();

		const planned = change(
			(now) => removeStep(now, "b"),
			(now) => placeStep(now, three, "two"),
			(now) => moveStep(now, "three", 1),
		);
		// Both chapters begin with the same step now.
		expect(list(planned)).toBe("one a -b two three c d");
		expect(inThisTake(planned)).toBe("one a b two three c d");

		const last = change((now) => placeStep(now, three, null));
		expect(last.steps[6]).toMatchObject({ id: "three", startMs: 4400 });
		const gone = readAgentSteps(applyStepsChange(last, removeStep(last, "three")));
		expect(gone).toEqual(file);
	});

	it("move a chapter with a step that only the next take has", () => {
		const planned = change(
			(now) => placeStep(now, { ...newStep("keys"), id: "new", keys: "enter" }, "b"),
			(now) => placeStep(now, { ...newStep("chapter"), id: "three", note: "Middle" }, "new"),
		);
		expect(list(planned)).toBe("one a three +new b two c d");
		expect(planned.steps.find(({ id }) => id === "three")?.startMs).toBe(2000);
	});
});

describe("a step", () => {
	it("says what it still needs", () => {
		const isMissing = (more: Partial<AgentStep>, isWeb = false) =>
			missingIn({ step: { id: "x", action: "click", ...more }, state: "new" }, isWeb);
		expect(isMissing({})).toBe("place");
		expect(isMissing({ label: "Save" })).toBeNull();
		// A browser finds places and elements, not words.
		expect(isMissing({ label: "Save" }, true)).toBe("place");
		expect(isMissing({ at: { cx: 0, cy: 0 } }, true)).toBeNull();
		expect(isMissing({ action: "type" })).toBe("text");
		expect(isMissing({ action: "type", secret: true })).toBeNull();
		expect(isMissing({ action: "keys", keys: "ctrl+" })).toBe("keys");
		expect(isMissing({ action: "keys", keys: "ctrl+s" })).toBeNull();
		expect(isMissing({ action: "wait" })).toBeNull();
		// It was outside the picture in this take, and is asked about then.
		const [outside] = planRows({
			version: 2,
			steps: [step("a", 0, { at: undefined, label: undefined })],
		});
		expect(missingIn(outside, false)).toBeNull();
	});

	it("knows the keys that it can press", () => {
		expect(["ctrl+s", "enter", "Cmd+Shift+4", "ctrl++"].map(isKeys)).toEqual([
			true,
			true,
			true,
			true,
		]);
		expect(["", "ctrl", "ctrl+", "hello", "foo+s", undefined].map(isKeys)).toEqual([
			false,
			false,
			false,
			false,
			false,
			false,
		]);
	});

	it("is shown right before it does something", () => {
		expect(momentOf(file, "a", 9000)).toBe(1180);
		expect(momentOf(file, "b", 9000)).toBe(1980);
		const planned = change(
			(now) => placeStep(now, { ...newStep("click"), id: "first" }, "one"),
			(now) => placeStep(now, { ...newStep("click"), id: "middle" }, "two"),
			(now) => placeStep(now, { ...newStep("click"), id: "last" }, null),
		);
		expect(momentOf(planned, "first", 9000)).toBe(980);
		expect(momentOf(planned, "middle", 9000)).toBe(2980);
		expect(momentOf(planned, "last", 9000)).toBe(9000);
	});
});
