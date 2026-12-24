import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type AgentStep, agentStepsPath, type PlannedStep } from "../../../src/shared/agentSteps";

vi.mock("electron", () => ({ app: { getPath: () => "/tmp", getAppPath: () => "/tmp" } }));

import { firstTake, loadLastTake, placeInPlan, privateTexts, readLastTake } from "./lastTake";

const plan: PlannedStep[] = [
	{ id: "a", action: "chapter", note: "Sign in" },
	{ id: "b", action: "click", label: "Password" },
	{ id: "c", action: "type", secret: true },
	{ id: "d", action: "type", text: "Website" },
	{ id: "e", action: "chapter", note: "Pay" },
	{ id: "f", action: "type", secret: true, note: "The card" },
];

describe("the last take", () => {
	it("knows which steps need private text, and where it goes", () => {
		expect(privateTexts(plan)).toEqual([
			{ id: "c", index: 2, field: "Password" },
			{ id: "f", index: 4, field: "The card" },
		]);
		expect(privateTexts([{ id: "x", action: "type", secret: true }])).toEqual([
			{ id: "x", index: 1 },
		]);
	});

	it("counts without chapters", () => {
		expect(placeInPlan(plan, 1)).toEqual({ index: 1, count: 4 });
		expect(placeInPlan(plan, 5)).toEqual({ index: 4, count: 4 });
	});

	it("can be only a script, which says all there is to know", async () => {
		const target = { kind: "window", title: "App", size: { width: 800, height: 600 } } as const;
		const last = firstTake("/repo/My demo.yaml", target, [
			{ id: "1", action: "click", label: "Open", nearText: "Budget" },
			{ id: "2", action: "keys", keys: "Escape" },
			{ id: "3", action: "click", at: { cx: 0.5, cy: 0.25 } },
		]);
		expect(last).toMatchObject({ name: "My demo", file: { target } });
		const read = await readLastTake(last, () => undefined);
		expect(read.size).toEqual({ width: 800, height: 600 });
		expect(read.picture).toBeUndefined();
		const { steps } = await read.look({ width: 800, height: 600 });
		expect([...steps.keys()]).toEqual(["1", "3"]);
		expect(steps.get("1")?.target).toMatchObject({ label: "Open", nearText: "Budget" });
		expect(steps.get("3")?.target?.at).toEqual({ x: 400, y: 150 });
	});

	describe("of a project", () => {
		let dir: string;
		beforeAll(() => {
			// The system may give a short or linked name, and projects are saved with the real one.
			dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "last-take-")));
		});
		afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
		const click: AgentStep = { id: "b", action: "click", startMs: 0, endMs: 9, pressMs: 5 };

		function save(name: string, steps?: AgentStep[]) {
			const videoPath = path.join(dir, `${name}.mp4`);
			if (steps) {
				fs.writeFileSync(videoPath, "");
				fs.writeFileSync(agentStepsPath(videoPath), JSON.stringify({ version: 2, steps }));
			}
			const project = path.join(dir, `${name}.showrun`);
			fs.writeFileSync(project, JSON.stringify({ version: 2, videoPath, editor: {} }));
			return project;
		}

		it("has a name, a video and a plan", async () => {
			const project = save("My demo", [click]);
			expect(await loadLastTake(project)).toMatchObject({
				name: "My demo",
				videoPath: path.join(dir, "My demo.mp4"),
				plan: [{ id: "b", action: "click" }],
			});
		});

		it("finds its recording again when both moved together", async () => {
			const project = save("Moved", [click]);
			const copy = path.join(dir, "copy");
			fs.mkdirSync(copy);
			for (const name of fs.readdirSync(dir).filter((file) => file.startsWith("Moved")))
				fs.renameSync(path.join(dir, name), path.join(copy, name));
			const last = await loadLastTake(path.join(copy, path.basename(project)));
			expect(last.videoPath).toBe(path.join(copy, "Moved.mp4"));
			expect(last.project).toMatchObject({ videoPath: last.videoPath });
		});

		it("does what a script says instead", async () => {
			const last = await loadLastTake(save("Script", [click]), [
				{ id: "script-1", action: "keys", keys: "Escape" },
				{ id: "script-2", action: "click", label: "Save" },
			]);
			expect(last.plan.map(({ id }) => id)).toEqual(["script-1", "b"]);
		});

		it("says why it can't be shot again", async () => {
			await expect(loadLastTake(save("Gone"))).rejects.toThrow("is gone: Gone.mp4");
			const chapter: AgentStep = { id: "a", action: "chapter", startMs: 0, endMs: 0 };
			const title = save("Title only", [chapter]);
			await expect(loadLastTake(title)).rejects.toThrow("doesn't know what was done");
			const broken = path.join(dir, "Broken.showrun");
			fs.writeFileSync(broken, '{"videoPath": 4}');
			await expect(loadLastTake(broken)).rejects.toThrow("damaged");
		});
	});
});
