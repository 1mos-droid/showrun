import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type AgentStep, agentStepsPath, type PlannedStep } from "../../../src/shared/agentSteps";

const ffmpeg = createRequire(import.meta.url)("ffmpeg-static") as string | null;
const read = vi.hoisted(() => ({ program: "", videos: 0 }));
vi.mock("electron", () => ({ app: { getPath: () => "/tmp", getAppPath: () => "/tmp" } }));
vi.mock("../../ipc/ffmpeg/binary", () => ({
	getFfmpegBinaryPath: async () => {
		read.videos++;
		return read.program;
	},
}));

import { changeTakeSteps, loadTakeSteps, readTakeTargets } from "./takeSteps";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "take-steps-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let video: string;
beforeEach(() => {
	video = path.join(fs.mkdtempSync(path.join(dir, "take-")), "recording.webm");
});

const click = (id: string, startMs: number, cx: number, cy: number): AgentStep => ({
	id,
	action: "click",
	startMs,
	endMs: startMs + 400,
	at: { cx, cy },
	button: "left",
	count: 1,
});
const save = (content: unknown) =>
	fs.writeFileSync(agentStepsPath(video), JSON.stringify(content), "utf8");
const saved = () => JSON.parse(fs.readFileSync(agentStepsPath(video), "utf8"));
const savePointer = (samples: unknown[]) =>
	fs.writeFileSync(`${video}.cursor.json`, JSON.stringify({ version: 1, samples }), "utf8");
const press = (timeMs: number, cx: number, cy: number) => [
	{ timeMs, cx, cy, interactionType: "click", mouseButton: 1 },
	{ timeMs: timeMs + 60, cx, cy, interactionType: "mouseup", mouseButton: 1 },
];

describe("loading a take's steps", () => {
	it("uses the log, or else the clicks", async () => {
		expect(await loadTakeSteps(video)).toBeNull();
		savePointer(press(1000, 0.5, 0.5));
		expect((await loadTakeSteps(video))?.steps).toMatchObject([
			{ id: "1-1000", action: "click", at: { cx: 0.5, cy: 0.5 } },
		]);
		save({ version: 1, steps: [{ action: "keys", startMs: 0, endMs: 10, keys: "enter" }] });
		expect((await loadTakeSteps(video))?.steps).toMatchObject([{ keys: "enter" }]);
	});

	it("never takes a file it can't read for an empty one", async () => {
		save({ version: 9, steps: [] });
		await expect(loadTakeSteps(video)).rejects.toThrow("newer version");
		await expect(changeTakeSteps(video, (file) => file)).rejects.toThrow("newer version");
		expect(saved().version).toBe(9);
		fs.writeFileSync(agentStepsPath(video), "{");
		await expect(loadTakeSteps(video)).rejects.toThrow("damaged");
	});
});

describe("changing a take's steps", () => {
	it("makes one change after the other, also when one fails", async () => {
		savePointer(press(1000, 0.5, 0.5));
		const add = (id: string) =>
			changeTakeSteps(video, (file) => ({
				...file,
				next: [...(file.next ?? []), { id, action: "keys", keys: "enter" }],
			}));
		const failing = () =>
			changeTakeSteps(video, () => {
				throw new Error("no");
			});
		const results = await Promise.allSettled([add("a"), failing(), add("b"), add("c")]);
		expect(results.map(({ status }) => status)).toEqual([
			"fulfilled",
			"rejected",
			"fulfilled",
			"fulfilled",
		]);
		expect(saved().next.map(({ id }: { id: string }) => id)).toEqual(["a", "b", "c"]);
		expect(saved().steps).toHaveLength(1);
		// Nothing else is left beside the video.
		expect(fs.readdirSync(path.dirname(video)).sort()).toEqual([
			"recording.webm.cursor.json",
			"recording.webm.steps.json",
		]);
		if (process.platform !== "win32")
			expect(fs.statSync(agentStepsPath(video)).mode & 0o777).toBe(0o600);
	});
});

describe.skipIf(!ffmpeg || !fs.existsSync(ffmpeg))("naming what a step was on", () => {
	const example = path.join(dir, "example.webm");
	/** "Save", at the right end of the row of buttons. */
	const saveButton = [0.825, 0.75] as const;

	beforeAll(() => {
		read.program = ffmpeg as string;
		// A real dialog for two seconds, then an empty screen: the click closed it.
		const dialog = path.join(__dirname, "..", "fixtures", "save-dialog.png");
		execFileSync(read.program, [
			...["-hide_banner", "-loglevel", "error", "-y"],
			...["-loop", "1", "-t", "2", "-framerate", "10", "-i", dialog],
			...["-f", "lavfi", "-t", "1", "-i", "color=white:size=480x220:rate=10"],
			...["-filter_complex", "[0:v]format=yuv420p,setsar=1[a];[a][1:v]concat=n=2[v]"],
			...["-map", "[v]", "-c:v", "libvpx", "-b:v", "2M", example],
		]);
	});
	beforeEach(() => {
		read.videos = 0;
		fs.copyFileSync(example, video);
	});

	it("reads the label just before the click, once, and saves it", async () => {
		savePointer([...press(1900, ...saveButton), ...press(2600, 0.2, 0.2)]);
		const progress = vi.fn();
		const [file, same] = await Promise.all([
			readTakeTargets(video, progress),
			readTakeTargets(video),
		]);
		expect(same).toBe(file);
		const [dialog, empty] = file?.steps ?? [];
		expect(dialog.label).toBe("Save");
		expect(dialog.box?.x).toBeGreaterThan(0.7);
		expect(dialog.near?.text).toBe("Don't Save");
		// There is nothing to name on an empty screen.
		expect(empty.label ?? empty.near).toBeUndefined();
		expect(progress).toHaveBeenLastCalledWith(2, 2);
		expect(saved()).toEqual(file);
		expect(await readTakeTargets(video)).toEqual(file);
		expect(read.videos).toBe(1);
	});

	it("keeps labels that are known, and changes made meanwhile", async () => {
		const known = { ...click("known", 0, ...saveButton), label: "Keep" };
		save({ version: 2, steps: [known, click("new", 500, ...saveButton)] });
		const naming = readTakeTargets(video);
		const planned = (id: string, cx: number, cy: number): PlannedStep => ({
			id,
			action: "click",
			at: { cx, cy },
		});
		await changeTakeSteps(video, (file) => ({
			...file,
			// This one was moved to another place, so the old label doesn't fit.
			next: [planned("new", ...saveButton), planned("known", 0.1, 0.1)],
		}));
		const file = await naming;
		expect(file?.steps.map(({ label }) => label)).toEqual(["Keep", "Save"]);
		expect(file?.next?.map(({ label }) => label)).toEqual(["Save", undefined]);
	});

	it("says when the video can't be read", async () => {
		savePointer(press(1000, 0.5, 0.5));
		fs.writeFileSync(video, "not a video");
		await expect(readTakeTargets(video)).rejects.toThrow("Could not read a picture");
		expect(fs.existsSync(agentStepsPath(video))).toBe(false);
	});
});
