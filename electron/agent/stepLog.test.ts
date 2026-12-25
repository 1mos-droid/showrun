import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentStepsPath } from "../../src/shared/agentSteps";
import { createStepLog, describeSteps } from "./stepLog";

const dirs: string[] = [];
afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function setup() {
	let time = 0;
	const area = { x: 200, y: 100, width: 100, height: 100 };
	const log = createStepLog({ elapsedMs: () => time, area: () => ({ ...area }) });
	const at = (ms: number) => {
		time = ms;
	};
	return { log, at, area };
}

async function video() {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "step-log-"));
	dirs.push(dir);
	return path.join(dir, "recording-1.webm");
}

describe("step log", () => {
	it("times steps on the video's clock and places them in the recording", async () => {
		const { log, at } = setup();
		log.setTarget({ kind: "window", title: "Notes" });
		log.begin();
		at(1000);
		expect(log.chapter(" Write a note ")).toBe(true);
		await log.record("click", "Open the editor", async (draft) => {
			Object.assign(draft, { at: { x: 250, y: 125 }, button: "left", count: 1 });
			Object.assign(draft, { label: "Edit", box: { x: 240, y: 120, width: 20, height: 10 } });
			at(1800);
		});
		await log.record("click", undefined, async (draft) => {
			draft.at = { x: 5, y: 5 };
		});
		const { steps, ...file } = log.current();
		expect(file).toEqual({
			version: 2,
			target: { kind: "window", title: "Notes", size: { width: 100, height: 100 } },
		});
		expect(new Set(steps.map(({ id }) => id)).size).toBe(3);
		expect(steps.map(({ id: _, ...step }) => step)).toEqual([
			{ action: "chapter", startMs: 1000, endMs: 1000, note: "Write a note" },
			{
				action: "click",
				startMs: 1000,
				endMs: 1800,
				note: "Open the editor",
				button: "left",
				count: 1,
				label: "Edit",
				at: { cx: 0.5, cy: 0.25 },
				box: { x: 0.4, y: 0.2, width: 0.2, height: 0.1 },
			},
			// Outside the recording, so it has no place in it.
			{ action: "click", startMs: 1800, endMs: 1800 },
		]);
	});

	it("places a step where it began, even when it moves the window", async () => {
		const { log, area } = setup();
		log.begin();
		await log.record("drag", undefined, async (draft) => {
			Object.assign(draft, { at: { x: 250, y: 101 }, to: { x: 270, y: 131 } });
			area.x += 20;
			area.y += 30;
		});
		expect(log.current().steps[0]).toMatchObject({
			at: { cx: 0.5, cy: 0.01 },
			to: { cx: 0.7, cy: 0.31 },
		});
	});

	it("keeps the id of a step that is played again", async () => {
		const { log } = setup();
		log.begin();
		log.chapter("Start", "first");
		await log.record("click", undefined, async (draft) => {
			draft.id = "second";
		});
		expect(log.current().steps.map(({ id }) => id)).toEqual(["first", "second"]);
	});

	it("leaves the search for a target out of the step", async () => {
		const { log, at } = setup();
		log.begin();
		await log.record("click", undefined, async (draft, acting) => {
			at(5000);
			acting();
			draft.label = "Save";
			at(5400);
		});
		expect(log.current().steps[0]).toMatchObject({ startMs: 5000, endMs: 5400 });
	});

	it("logs only during a take, and never a failed action", async () => {
		const { log } = setup();
		expect(await log.record("keys", undefined, async () => "done")).toBe("done");
		expect(log.chapter("Too early")).toBe(false);
		log.begin();
		await expect(
			log.record("click", undefined, async () => {
				throw new Error("no such label");
			}),
		).rejects.toThrow("no such label");
		// The take ends while an action is still running.
		await log.record("type", undefined, async () => log.end());
		expect(log.current().steps).toEqual([]);
	});

	it("never saves private text", async () => {
		const { log } = setup();
		const file = await video();
		log.begin();
		await log.record("type", "Enter the password", async (draft) => {
			Object.assign(draft, { text: "hunter2", secret: true });
		});
		log.end();
		await log.save(file);
		const saved = await fs.readFile(agentStepsPath(file), "utf8");
		expect(saved).not.toContain("hunter2");
		expect(JSON.parse(saved).steps[0]).toMatchObject({ action: "type", secret: true });
		expect(describeSteps(log.current())).toContain("type (private text) (Enter the password)");
		if (process.platform !== "win32")
			expect((await fs.stat(agentStepsPath(file))).mode & 0o777).toBe(0o600);
	});

	it("gives the times of the edited video when the editor knows them", async () => {
		const { log } = setup();
		log.begin();
		log.chapter("Begin", "one");
		await log.record("wait", undefined, async (draft) => {
			draft.id = "pause";
		});
		await log.record("keys", undefined, async (draft) => {
			Object.assign(draft, { id: "save", keys: "ctrl+s" });
		});
		log.end();
		const file = log.current();
		const at = (startMs: number) => ({ startMs, endMs: startMs });
		const shown = { one: at(0), pause: null, save: at(2345) };
		expect(describeSteps(file, { shown, isPreparing: false }).split("\n")).toEqual([
			expect.stringContaining('Times are in the edited video. What says "cut" isn\'t in it.'),
			"  0.00s == Begin",
			"   cut wait 0 ms",
			"  2.35s press ctrl+s",
		]);
		expect(describeSteps(file, { shown, isPreparing: true })).toContain("call this again");
		expect(describeSteps(file, null)).toContain("Times are in the recording");
		expect(describeSteps(file)).not.toContain("Times are");
	});

	it("takes places from the recorded pointer where the desktop doesn't tell what is recorded", async () => {
		const file = await video();
		let time = 0;
		const log = createStepLog({
			elapsedMs: () => time,
			area: () => null,
			cursor: async () => [{ timeMs: 400, cx: 0.3, cy: 0.7, interactionType: "move" }],
		});
		log.begin();
		await log.record("click", undefined, async (draft) => {
			Object.assign(draft, { at: { x: 500, y: 600 }, button: "left" });
			time = 500;
		});
		await log.record("keys", undefined, async (draft) => {
			draft.keys = "enter";
		});
		await log.save(file, { nativeStop: true });
		const { steps } = JSON.parse(await fs.readFile(agentStepsPath(file), "utf8"));
		expect(steps[0].at).toEqual({ cx: 0.3, cy: 0.7 });
		expect(steps[1].at).toBeUndefined();
	});

	it("never gets in the way of a recording", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const fail = () => {
			throw new Error("The screen is gone.");
		};
		const log = createStepLog({ elapsedMs: () => 0, area: fail, source: fail });
		log.setTarget({ kind: "screen", name: "DP-1" });
		log.begin();
		log.chapter("Start");
		log.end();
		expect(log.current()).toMatchObject({
			target: { name: "DP-1" },
			steps: [{ note: "Start" }],
		});
		expect(warn).toHaveBeenCalled();
		warn.mockRestore();
	});

	it("remembers the size a window had first", async () => {
		const { log, area } = setup();
		log.setTarget({ kind: "window", title: "Notes" });
		log.begin();
		await log.record("click", undefined, async () => undefined);
		area.width = 900;
		await log.record("click", undefined, async () => undefined);
		log.end();
		expect(log.current().target?.size).toEqual({ width: 100, height: 100 });
	});

	it("saves each take with its own video, even when the next has started", async () => {
		const { log } = setup();
		const first = await video();
		const second = await video();
		log.begin();
		log.chapter("First");
		log.end();
		log.begin();
		log.chapter("Second");
		await log.save(first);
		// Native recorders save before the recording is marked as stopped.
		await log.save(second, { nativeStop: true });
		const title = async (file: string) =>
			JSON.parse(await fs.readFile(agentStepsPath(file), "utf8")).steps[0].note;
		expect(await title(first)).toBe("First");
		expect(await title(second)).toBe("Second");
	});

	it("never saves a cancelled take beside the next native recording", async () => {
		const { log } = setup();
		const file = await video();
		log.begin();
		await log.record("type", undefined, async (draft) => {
			draft.text = "from the cancelled take";
		});
		// Stopped and discarded, so its video is never saved.
		log.end();
		log.begin();
		log.chapter("Retake");
		await log.save(file, { nativeStop: true });
		const saved = JSON.parse(await fs.readFile(agentStepsPath(file), "utf8"));
		expect(saved.steps.map((step: { note?: string }) => step.note)).toEqual(["Retake"]);
		expect(JSON.stringify(saved)).not.toContain("cancelled take");
	});

	it("writes nothing for a take without agent steps", async () => {
		const { log } = setup();
		const file = await video();
		log.begin();
		log.end();
		await log.save(file);
		await expect(fs.access(agentStepsPath(file))).rejects.toThrow();
	});

	it("keeps a scroll in the page's points where it is told to", async () => {
		const area = { x: 0, y: 0, width: 390, height: 844 };
		const log = createStepLog({ elapsedMs: () => 0, area: () => area, notchPx: 100 });
		log.begin();
		await log.record("scroll", undefined, async (draft) => {
			Object.assign(draft, { dx: -1, dy: 8 });
		});
		await log.record("click", undefined, async () => undefined);
		const [scroll, click] = log.current().steps;
		expect(scroll).toMatchObject({ dx: -100, dy: 800 });
		expect(click).not.toHaveProperty("dy");
	});
});
