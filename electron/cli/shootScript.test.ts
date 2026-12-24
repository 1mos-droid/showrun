import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptStep } from "../script/demoScript";
import { readOutput } from "../script/outputs";
import { loadScript, outputsOf, readPrivateTexts } from "./shootScript";

vi.mock("electron", () => ({
	app: { getPath: () => os.tmpdir(), isPackaged: false },
	BrowserWindow: class {},
	ipcMain: { on: () => undefined, handle: () => undefined },
	desktopCapturer: {},
	screen: {},
}));

let folder: string;
beforeEach(async () => {
	folder = await fs.mkdtemp(path.join(os.tmpdir(), "showrun-cli-"));
});
afterEach(() => fs.rm(folder, { recursive: true, force: true }));

const write = async (name: string, content: string | object) => {
	const file = path.join(folder, name);
	await fs.mkdir(path.dirname(file), { recursive: true });
	await fs.writeFile(file, typeof content === "string" ? content : JSON.stringify(content));
	return file;
};
const files = (list: { file: string }[]) => list.map(({ file }) => file);

describe("loadScript", () => {
	it("reads a script without an old take", async () => {
		const file = await write(
			"demo.yaml",
			"record: { window: Notes }\nsteps:\n  - click: New\n",
		);
		const script = await loadScript(file);
		expect(script.path).toBe(file);
		expect(script.last.file.target).toEqual({ kind: "window", title: "Notes" });
		expect(script.last.plan).toMatchObject([{ action: "click", label: "New" }]);
	});

	it.each([
		["steps:\n  - klick: New\n", /^demo\.yaml: /],
		["look: gone.showrun\nsteps:\n  - click: New\n", "gone.showrun: This file is gone."],
	])("says what is wrong with a script", async (content, message) => {
		await expect(loadScript(await write("demo.yaml", content))).rejects.toThrow(message);
	});

	it("says when there is no script", async () => {
		await expect(loadScript(path.join(folder, "demo.yaml"))).rejects.toThrow(
			"There is no script",
		);
	});

	it("keeps the size of the last take for a window that is called something else now", async () => {
		await write("take/video.webm", "not a real video");
		await write("take/video.webm.steps.json", {
			version: 2,
			target: { kind: "window", title: "Notes 1", size: { width: 800, height: 600 } },
			steps: [{ id: "a", action: "click", startMs: 0, endMs: 100, label: "New" }],
		});
		await write("demo.showrun", {
			version: 2,
			videoPath: "take/video.webm",
			editor: {},
		});
		const file = await write(
			"demo.yaml",
			"record: { window: Notes 2 }\nlook: demo.showrun\nsteps:\n  - click: New\n",
		);
		const { last } = await loadScript(file);
		expect(last.file.target).toEqual({
			kind: "window",
			title: "Notes 2",
			size: { width: 800, height: 600 },
		});
		expect(last.plan.map(({ id }) => id)).toEqual(["a"]);
	});
});

describe("outputsOf", () => {
	const script = { path: path.resolve("/app/demos/tour.yaml"), steps: [], outputs: undefined };
	const own = [readOutput({ file: "media/tour.gif" })];
	const asked = [readOutput({ file: "tour.mp4" })];

	it("makes a video beside the script when nothing is said", () => {
		expect(files(outputsOf(script, { outputs: [] }))).toEqual([
			path.resolve("/app/demos/tour.mp4"),
		]);
	});

	it("puts the script's own files beside it, and those of the command where that was typed", () => {
		expect(files(outputsOf({ ...script, outputs: own }, { outputs: [] }))).toEqual([
			path.resolve("/app/demos/media/tour.gif"),
		]);
		expect(files(outputsOf({ ...script, outputs: own }, { outputs: asked }))).toEqual([
			path.resolve("tour.mp4"),
		]);
	});

	it("puts everything into the folder that was asked for", () => {
		expect(
			files(outputsOf({ ...script, outputs: own }, { outputs: [], folder: "/tmp/out" })),
		).toEqual([path.resolve("/tmp/out/media/tour.gif")]);
	});

	it("says before the recording that there are no chapters", () => {
		const outputs = [readOutput({ file: "chapters/*.gif" })];
		expect(() => outputsOf(script, { outputs })).toThrow("There are no chapters");
		const chapter = { id: "c", action: "chapter", note: "Start" } as ScriptStep;
		expect(outputsOf({ ...script, steps: [chapter] }, { outputs })).toHaveLength(1);
	});
});

describe("readPrivateTexts", () => {
	const type = (id: string, name?: string): ScriptStep => ({
		id,
		action: "type",
		secret: true,
		...(name ? { private: name } : {}),
	});

	it("takes them from the environment", () => {
		expect(
			readPrivateTexts(
				[type("a", "password"), type("b", "api key"), { id: "c", action: "click" }],
				{
					SHOWRUN_TEXT_PASSWORD: "one",
					SHOWRUN_TEXT_API_KEY: "two",
				},
			),
		).toEqual({ a: "one", b: "two" });
	});

	it("names every variable that is missing, once", () => {
		expect(() =>
			readPrivateTexts([type("a", "password"), type("b", "password"), type("c", "code")], {}),
		).toThrow("Put it in SHOWRUN_TEXT_PASSWORD and SHOWRUN_TEXT_CODE and try again.");
	});
});
