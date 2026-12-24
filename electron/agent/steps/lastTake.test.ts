import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type AgentStep, agentStepsPath, type PlannedStep } from "../../../src/shared/agentSteps";

vi.mock("electron", () => ({ app: { getPath: () => "/tmp", getAppPath: () => "/tmp" } }));

import { loadLastTake, placeInPlan, privateTexts } from "./lastTake";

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

	describe("of a project", () => {
		let dir: string;
		beforeAll(() => {
			dir = fs.mkdtempSync(path.join(os.tmpdir(), "last-take-"));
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
