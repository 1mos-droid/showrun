import { describe, expect, it, vi } from "vitest";
import type { AgentStep, AgentStepsFile } from "@/shared/agentSteps";
import { applyStepsChange, type TakeStepsChange } from "@/shared/takeSteps";
import { type ClipRegion, DEFAULT_CROP_REGION } from "../types";
import { type AgentStepsEdit, agentSteps, countSteps, editedSteps } from "./agentSteps";

vi.mock("react-dom", () => ({ flushSync: (work: () => unknown) => work() }));

const steps: AgentStep[] = [
	{ id: "one", action: "chapter", startMs: 0, endMs: 0, note: "Make a project" },
	{
		id: "open",
		action: "click",
		startMs: 1000,
		pressMs: 1500,
		endMs: 1600,
		at: { cx: 0.5, cy: 0.25 },
		label: "New project",
		box: { x: 0.45, y: 0.2, width: 0.1, height: 0.1 },
		note: "Every project begins here",
	},
	{ id: "name", action: "type", startMs: 2000, endMs: 3000, text: "Website" },
	{ id: "pause", action: "wait", startMs: 3000, endMs: 6000 },
	{ id: "two", action: "chapter", startMs: 6000, endMs: 6000, note: "Share it" },
	{ id: "secret", action: "type", startMs: 6200, endMs: 7000, secret: true },
	{ id: "send", action: "click", startMs: 7000, pressMs: 7400, endMs: 7500 },
];
/** The pause is cut out, and the rest is shown twice as fast. */
const clips: ClipRegion[] = [
	{ id: "clip-1", startMs: 0, endMs: 3000, speed: 1 },
	{ id: "clip-2", startMs: 3000, endMs: 5000, sourceStartMs: 6000, speed: 2 },
];

function setup(file: AgentStepsFile | null = { version: 2, steps }, more: object = {}) {
	const state = { file, isCurrent: true };
	const t = {
		clipRegions: clips,
		autoCaptions: [] as unknown[],
		autoCaptionSettings: { enabled: false, fontSize: 30, maxRows: 1 },
		setAutoCaptions: vi.fn(),
		setAutoCaptionSettings: vi.fn(),
	};
	const take = {
		get file() {
			return state.file;
		},
		isLoaded: true,
		read: vi.fn(async () => state.file),
		findStill: vi.fn(async () => [{ startMs: 3000, endMs: 6000 }]),
		change: vi.fn(async (change: TakeStepsChange) => {
			if (state.file) state.file = applyStepsChange(state.file, change);
			return true;
		}),
		...more,
	};
	const cutWaits = vi.fn((): { cutMs: number } | null => ({ cutMs: 2100.4 }));
	const input = {
		take,
		t,
		crop: DEFAULT_CROP_REGION,
		cutWaits,
		stillCurrent: () => state.isCurrent,
	} as unknown as Parameters<typeof agentSteps>[0];
	const run = (edit: AgentStepsEdit) => agentSteps(input, edit);
	return { run, state, t, take, cutWaits, input };
}

describe("an agent reading the steps", () => {
	it("gets their times and places in the edited video", async () => {
		const { run } = setup();
		expect(await run({ action: "steps", op: "read" })).toEqual({
			steps: [
				{
					id: "open",
					does: "Click “New project”",
					note: "Every project begins here",
					atMs: 1500,
					place: { x: 45, y: 20, width: 10, height: 10 },
				},
				{ id: "name", does: "Type “Website”", atMs: 2000, untilMs: 3000 },
				{ id: "pause", does: "Wait 3 s", atMs: null },
				{ id: "secret", does: "Type private text", atMs: 3100, untilMs: 3500 },
				{ id: "send", does: "Click", atMs: 3700 },
			],
			chapters: [
				{ title: "Make a project", startsWith: "open", startMs: 0, endMs: 3000 },
				{ title: "Share it", startsWith: "secret", startMs: 3000, endMs: 5000 },
			],
		});
	});

	it("measures places in the picture that is left after cropping", async () => {
		const { input } = setup();
		const crop = { x: 0.25, y: 0, width: 0.5, height: 0.5 };
		const result = await agentSteps({ ...input, crop }, { action: "steps", op: "read" });
		expect(result).toMatchObject({
			steps: [{ place: { x: 40, y: 40, width: 20, height: 20 } }, {}, {}, {}, {}],
		});
	});

	it("doesn't wait forever for the names of buttons", async () => {
		vi.useFakeTimers();
		try {
			const { run } = setup(undefined, { read: () => new Promise(() => undefined) });
			const result = run({ action: "steps", op: "read" });
			await vi.advanceTimersByTimeAsync(20_000);
			expect(await result).toMatchObject({ stillReadingNames: true });
		} finally {
			vi.useRealTimers();
		}
	});

	it("is told when nothing is known", async () => {
		const { run } = setup(null);
		expect(await run({ action: "steps", op: "read" })).toEqual({
			error: expect.stringContaining("no steps"),
		});
		expect(countSteps(null, clips)).toEqual({ steps: 0, chapters: 0 });
		expect(countSteps({ version: 2, steps }, clips)).toEqual({ steps: 4, chapters: 2 });
	});
});

describe("the times for whoever made the recording", () => {
	it("say what was cut out, and where each chapter begins", () => {
		const { shown, isPreparing } = editedSteps({ version: 2, steps }, clips, true);
		expect(isPreparing).toBe(true);
		expect(shown).toEqual({
			one: { startMs: 0, endMs: 3000 },
			open: { startMs: 1500, endMs: 1500 },
			name: { startMs: 2000, endMs: 3000 },
			pause: null,
			two: { startMs: 3000, endMs: 5000 },
			secret: { startMs: 3100, endMs: 3500 },
			send: { startMs: 3700, endMs: 3700 },
		});
	});
	it("are empty for a recording without steps", () => {
		expect(editedSteps(null, clips, false)).toEqual({ shown: {}, isPreparing: false });
	});
});

describe("an agent changing the steps", () => {
	it("writes notes and puts chapters where steps begin", async () => {
		const { run, state } = setup();
		const result = await run({
			action: "steps",
			op: "edit",
			notes: [
				{ id: "open", text: "" },
				{ id: "send", text: "Everyone gets a message" },
			],
			chapters: [
				{ title: "Name it", startsWith: "name" },
				{ title: "Send it", startsWith: "send" },
			],
		});
		expect(result).toEqual({ notes: 2, chapters: 2 });
		const { steps = [], next } = state.file ?? {};
		expect(steps.map(({ id, action, note }) => (action === "chapter" ? note : id))).toEqual([
			"open",
			"Name it",
			"name",
			"pause",
			"secret",
			"Send it",
			"send",
		]);
		expect(steps.find(({ id }) => id === "send")?.note).toBe("Everyone gets a message");
		expect(steps.find(({ id }) => id === "open")).not.toHaveProperty("note");
		// The next take still does the same.
		expect(next).toBeUndefined();
	});

	it("keeps what the next take does differently, with the new chapters in it", async () => {
		const plan = steps
			.filter(({ id }) => id !== "name")
			.map(({ startMs: _, endMs: __, pressMs: ___, ...step }) => step);
		const { run, state } = setup({ version: 2, steps, next: plan });
		await run({
			action: "steps",
			op: "edit",
			chapters: [
				{ title: "Name it", startsWith: "name" },
				{ title: "Send it", startsWith: "send" },
			],
		});
		expect(
			state.file?.next?.map(({ id, action, note }) => (action === "chapter" ? note : id)),
		).toEqual(["open", "Name it", "pause", "secret", "Send it", "send"]);
	});

	it("refuses unknown steps, and two chapters in one place", async () => {
		const { run, take } = setup();
		const edits: AgentStepsEdit[] = [
			{ action: "steps", op: "edit" },
			{ action: "steps", op: "edit", notes: [{ id: "gone", text: "?" }] },
			{ action: "steps", op: "edit", notes: [{ id: "one", text: "?" }] },
			{ action: "steps", op: "edit", chapters: [{ title: "A", startsWith: "gone" }] },
			{
				action: "steps",
				op: "edit",
				chapters: [
					{ title: "A", startsWith: "open" },
					{ title: "B", startsWith: "open" },
				],
			},
		];
		for (const edit of edits) expect(await run(edit)).toEqual({ error: expect.any(String) });
		expect(take.change).not.toHaveBeenCalled();
	});

	it("says when it couldn't be saved", async () => {
		const { run } = setup(undefined, { change: async () => false });
		expect(
			await run({ action: "steps", op: "edit", notes: [{ id: "open", text: "Hi" }] }),
		).toEqual({ error: expect.stringContaining("couldn't be saved") });
	});
});

describe("an agent using the steps", () => {
	it("cuts the waiting time, unless the project changed meanwhile", async () => {
		const { run, state, cutWaits } = setup();
		expect(await run({ action: "steps", op: "cut_waiting" })).toEqual({ cutMs: 2100 });
		expect(cutWaits).toHaveBeenCalledWith([{ startMs: 3000, endMs: 6000 }]);
		cutWaits.mockReturnValue(null);
		expect(await run({ action: "steps", op: "cut_waiting" })).toEqual({ cutMs: 0 });
		state.isCurrent = false;
		cutWaits.mockClear();
		expect(await run({ action: "steps", op: "cut_waiting" })).toEqual({
			error: expect.stringContaining("changed"),
		});
		expect(cutWaits).not.toHaveBeenCalled();
	});

	it("makes captions from notes, and asks before others go", async () => {
		const { run, t } = setup();
		t.autoCaptions.push({ id: "spoken" });
		expect(await run({ action: "steps", op: "captions", replaceExisting: false })).toEqual({
			error: expect.stringContaining("replacement"),
		});
		expect(t.setAutoCaptions).not.toHaveBeenCalled();
		expect(await run({ action: "steps", op: "captions", replaceExisting: true })).toEqual({
			captions: 1,
		});
		expect(t.setAutoCaptions).toHaveBeenCalledWith([
			expect.objectContaining({ text: "Every project begins here" }),
		]);
		expect(t.setAutoCaptionSettings).toHaveBeenCalledWith({
			enabled: true,
			fontSize: 30,
			maxRows: 2,
		});
	});

	it("needs notes for that", async () => {
		const { run } = setup({ version: 2, steps: steps.slice(2) });
		expect(await run({ action: "steps", op: "captions", replaceExisting: false })).toEqual({
			error: expect.stringContaining("edit_steps"),
		});
	});
});
