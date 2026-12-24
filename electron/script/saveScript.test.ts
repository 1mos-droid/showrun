import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type AgentStep,
	type AgentStepsFile,
	agentStepsPath,
	planNextTake,
} from "../../src/shared/agentSteps";

const ffmpeg = createRequire(import.meta.url)("ffmpeg-static") as string | null;
const hasFfmpeg = Boolean(ffmpeg && fs.existsSync(ffmpeg));
vi.mock("electron", () => ({ app: { getPath: () => "/tmp", getAppPath: () => "/tmp" } }));
vi.mock("../ipc/ffmpeg/binary", () => ({
	getFfmpegBinaryPath: async () => createRequire(import.meta.url)("ffmpeg-static"),
}));

import { loadLastTake } from "../agent/steps/lastTake";
import { probeTake } from "../agent/steps/takeSteps";
import { readDemoScript } from "./demoScript";
import { saveScript } from "./saveScript";

const box = { x: 0.8, y: 0.05, width: 0.1, height: 0.03 };
const steps: AgentStep[] = [
	{ id: "a", action: "chapter", note: "Sign in", startMs: 100, endMs: 100 },
	{
		id: "b",
		action: "click",
		label: "Your password",
		at: { cx: 0.85, cy: 0.06 },
		box,
		startMs: 200,
		pressMs: 700,
		endMs: 760,
	},
	{ id: "c", action: "type", secret: true, startMs: 1000, endMs: 1500 },
	{ id: "d", action: "click", at: { cx: 0.25, cy: 0.5 }, startMs: 1600, endMs: 1900 },
	{ id: "e", action: "type", startMs: 2000, endMs: 2100 },
	{ id: "f", action: "wait", startMs: 2100, endMs: 3100 },
];

describe.skipIf(!hasFfmpeg)("saving a project as a script", () => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "save-script-")));
	afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
	const run = (...args: string[]) =>
		execFileSync(ffmpeg as string, ["-hide_banner", "-loglevel", "error", "-y", ...args]);
	const film = path.join(root, "film.mp4");
	beforeAll(() => {
		// Large on purpose: every picture is a new one, saved whole.
		run(
			...["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=20:duration=4"],
			...["-vf", "format=yuv444p,scale=321:181"],
			...["-c:v", "libx264", "-qp", "8", "-g", "1", "-pix_fmt", "yuv444p", film],
		);
	});

	let home: string;
	let repo: string;
	let video: string;
	let projectPath: string;
	const write = (file: string, content: unknown) =>
		fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
	const read = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
	const target = { kind: "window", title: "Taskbook", app: "taskbook" } as const;
	const saveSteps = (more: Partial<AgentStepsFile> = {}) =>
		write(agentStepsPath(video), {
			version: 2,
			labelsRead: true,
			still: [{ startMs: 2200, endMs: 3000 }],
			target,
			steps,
			reshot: { notes: [], lengthMs: { before: 1, after: 2 } },
			...more,
		});

	beforeEach(() => {
		const dir = fs.mkdtempSync(path.join(root, "case-"));
		home = path.join(dir, "home");
		repo = path.join(dir, "repo");
		fs.mkdirSync(home);
		fs.mkdirSync(repo);
		video = path.join(home, "recording-1.mp4");
		fs.copyFileSync(film, video);
		saveSteps();
		write(`${video}.cursor.json`, { version: 1, samples: [{ timeMs: 0, cx: 0.5, cy: 0.5 }] });
		write(path.join(home, "recording-1.recordly-session.json"), {
			version: 2,
			videoFileName: "recording-1.mp4",
			webcamFileName: "recording-1-webcam.webm",
			timeOffsetMs: 0,
			captureSourceKind: "window",
			hideOverlayCursorByDefault: true,
		});
		write(path.join(home, "music.mp3"), "la la la");
		write(path.join(home, "beach.jpg"), "sand");
		projectPath = path.join(home, "Website (take 2).showrun");
		write(projectPath, {
			version: 2,
			projectId: "old",
			videoPath: video,
			history: { undo: [home] },
			editor: {
				wallpaper: path.join(home, "beach.jpg"),
				webcam: { enabled: true, sourcePath: path.join(home, "recording-1-webcam.webm") },
				zoomRegions: [{ id: "z" }],
				clipRegions: [],
				audioRegions: [
					{ id: "1", audioPath: path.join(home, "music.mp3") },
					{ id: "2", audioPath: path.join(home, "music.mp3") },
					{ id: "3", audioPath: path.join(home, "gone.mp3") },
				],
			},
		});
	});

	it("can be shot from another folder, and says nothing about this one", async () => {
		const script = path.join(repo, "demo.yaml");
		expect(await saveScript(projectPath, script)).toEqual({
			path: script,
			command: "showrun shoot demo.yaml",
			variables: ["SHOWRUN_TEXT_YOUR_PASSWORD"],
			isTargetUnknown: false,
		});
		expect(fs.readFileSync(script, "utf8")).toBe(`# Shoot it with: showrun shoot demo.yaml
# Its zooms, cuts and texts are in demo.showrun. Open that in Showrun to change them.
# Private text comes from SHOWRUN_TEXT_YOUR_PASSWORD.

record:
  window: Taskbook
  app: taskbook

look: demo.showrun

steps:
  - chapter: Sign in
  - click: Your password
  - type private: your-password
  - click:
    at: 25% 50%
  - wait: 1s

outputs:
  - demo.mp4
`);
		const look = path.join(repo, "demo.showrun");
		const saved = fs.readFileSync(look, "utf8");
		expect(saved).not.toContain(home);
		const { projectId, editor, history } = read(look);
		expect(projectId).not.toBe("old");
		expect(history).toBeUndefined();
		expect(editor).toMatchObject({
			wallpaper: "./demo-take/beach.jpg",
			webcam: { enabled: false, sourcePath: null },
			zoomRegions: [{ id: "z" }],
			audioRegions: [
				{ audioPath: "demo-take/music.mp3" },
				{ audioPath: "demo-take/music.mp3" },
				{ audioPath: "gone.mp3" },
			],
		});
		expect(fs.readdirSync(path.join(repo, "demo-take")).sort()).toEqual([
			"beach.jpg",
			"music.mp3",
			"recording.mp4",
			"recording.mp4.cursor.json",
			"recording.mp4.steps.json",
			"recording.recordly-session.json",
		]);

		// It moves with the repository.
		const moved = path.join(root, "moved");
		fs.renameSync(repo, moved);
		fs.rmSync(home, { recursive: true });
		const { steps: written } = readDemoScript(
			fs.readFileSync(path.join(moved, "demo.yaml"), "utf8"),
		);
		const last = await loadLastTake(path.join(moved, "demo.showrun"), written);
		const copy = path.join(moved, "demo-take", "recording.mp4");
		expect(last).toMatchObject({ videoPath: copy, file: { target, steps } });
		expect(last.file.reshot).toBeUndefined();
		expect((last.project as { editor: object }).editor).toMatchObject({
			wallpaper: path.join(moved, "demo-take", "beach.jpg"),
			audioRegions: [{ audioPath: path.join(moved, "demo-take", "music.mp3") }, {}, {}],
		});
		const again = planNextTake({ version: 2, steps }).filter(({ id }) => id !== "e");
		expect(last.plan.map(({ id }) => id)).toEqual(again.map(({ id }) => id));
		expect(last.plan[1]).toMatchObject({ label: "Your password", box });

		const [was, now] = [fs.statSync(film).size, fs.statSync(copy).size];
		expect(now).toBeLessThan(was / 2);
		const { durationMs, width, height } = await probeTake(copy);
		expect([durationMs, width, height]).toEqual([4000, 322, 182]);
	});

	it("replaces its older files, but keeps what someone wrote into the script", async () => {
		const script = path.join(repo, "demo.yaml");
		await saveScript(projectPath, script);
		const folder = path.join(repo, "demo-take");
		write(path.join(folder, "recording.mic.m4a"), "an older voice");
		write(path.join(folder, "notes.txt"), "mine");
		const text = fs.readFileSync(script, "utf8");
		write(script, text.replace("  - demo.mp4", "  - docs/demo.gif\n  - docs/guide/"));
		saveSteps({ target: undefined, steps: steps.slice(3) });
		expect(await saveScript(projectPath, script)).toMatchObject({
			variables: [],
			isTargetUnknown: true,
		});
		const now = fs.readFileSync(script, "utf8");
		expect(now).toContain("  - docs/demo.gif\n  - docs/guide/\n");
		expect(now).toContain('# Check "record"');
		expect(readDemoScript(now).record).toEqual({ kind: "screen", name: "" });
		const names = fs.readdirSync(folder);
		expect(names).toContain("notes.txt");
		expect(names).not.toContain("recording.mic.m4a");
	});

	it("only writes the script when the look itself is open", async () => {
		const script = path.join(repo, "demo.yaml");
		await saveScript(projectPath, script);
		const look = path.join(repo, "demo.showrun");
		const before = fs.readFileSync(look, "utf8");
		const copy = path.join(repo, "demo-take", "recording.mp4");
		const file = read(agentStepsPath(copy));
		const next = planNextTake(file).map((step) =>
			step.id === "b" ? { ...step, label: "Password", box: undefined } : step,
		);
		write(agentStepsPath(copy), { ...file, next });
		fs.rmSync(script);
		await saveScript(look, script);
		expect(fs.readFileSync(script, "utf8")).toContain("- click: Password\n");
		expect(fs.readFileSync(look, "utf8")).toBe(before);
	});

	it("leaves files alone that aren't a script's", async () => {
		write(path.join(repo, "demo.showrun"), "someone's project");
		await expect(saveScript(projectPath, path.join(repo, "demo.yaml"))).rejects.toThrow(
			"demo.showrun is in that folder already",
		);
		write(path.join(repo, "demo.yaml"), "services: [web]");
		await expect(saveScript(projectPath, path.join(repo, "demo.yaml"))).rejects.toThrow(
			"demo.showrun is in that folder already",
		);
		await expect(saveScript(projectPath, path.join(repo, "demo.txt"))).rejects.toThrow(
			"ends with .yaml",
		);
		expect(fs.readdirSync(repo).sort()).toEqual(["demo.showrun", "demo.yaml"]);
	});
});
