import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type AgentStep, agentStepsPath } from "../../../src/shared/agentSteps";

const ffmpeg = createRequire(import.meta.url)("ffmpeg-static") as string | null;
const hasFfmpeg = Boolean(ffmpeg && fs.existsSync(ffmpeg));
vi.mock("electron", () => ({ app: { getPath: () => "/tmp", getAppPath: () => "/tmp" } }));
vi.mock("../../ipc/ffmpeg/binary", () => ({
	getFfmpegBinaryPath: async () => createRequire(import.meta.url)("ffmpeg-static"),
}));

import { createNextTake, nextTakeName } from "./nextTake";

describe("nextTakeName", () => {
	it("counts on from the last take", () => {
		expect(nextTakeName("Demo", 0)).toBe("Demo (take 2)");
		expect(nextTakeName("Demo (take 2)", 0)).toBe("Demo (take 3)");
		expect(nextTakeName("Demo (take 9)", 2)).toBe("Demo (take 12)");
		expect(nextTakeName("Demo (final)", 0)).toBe("Demo (final) (take 2)");
		expect(nextTakeName(" ", 0)).toBe("Demo (take 2)");
		expect(nextTakeName("x".repeat(300), 0).length).toBeLessThan(200);
	});
});

describe.skipIf(!hasFfmpeg)("the project for a new take", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "next-take-"));
	afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
	const run = (...args: string[]) =>
		execFileSync(ffmpeg as string, ["-hide_banner", "-loglevel", "error", "-y", ...args]);

	/** A white window whose menu opens at `menuMs`. */
	const film = (file: string, seconds: number, menuMs: number, sound: string[] = []) =>
		run(
			...["-f", "lavfi", "-i", `color=white:size=320x180:rate=10:duration=${seconds}`],
			...sound,
			...[
				"-vf",
				`drawbox=x=100:y=40:w=90:h=90:color=black:t=fill:enable='gte(t,${menuMs / 1000})'`,
			],
			...["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", file],
		);
	/** Two sentences, at 0.5 to 1.5 s and 4 to 5.5 s. */
	const voice =
		"aevalsrc='0.4*sin(2*PI*220*t)*(between(t,0.5,1.5)+between(t,4,5.5))':d=6:s=16000";
	const films = path.join(root, "films");
	beforeAll(() => {
		fs.mkdirSync(films);
		film(path.join(films, "old.mp4"), 6, 1200);
		film(path.join(films, "new.mp4"), 9, 1200);
		film(path.join(films, "loud.mp4"), 6, 1200, ["-f", "lavfi", "-i", voice]);
		run(...["-f", "lavfi", "-i", voice, path.join(films, "voice.wav")]);
	});

	let dir: string;
	let old: string;
	let now: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(root, "case-"));
		old = path.join(dir, "old.mp4");
		now = path.join(dir, "new.mp4");
		fs.copyFileSync(path.join(films, "old.mp4"), old);
		fs.copyFileSync(path.join(films, "new.mp4"), now);
		saveSteps(old, 4000, 0.8);
		// The app needs 3 s more, and the button is on the left now.
		saveSteps(now, 7000, 0.1);
	});

	const click = (id: string, pressMs: number, x: number): AgentStep => ({
		id,
		action: "click",
		startMs: pressMs - 300,
		pressMs,
		endMs: pressMs + 100,
		label: `Button ${id}`,
		box: { x, y: 0.1, width: 0.1, height: 0.05 },
		at: { cx: x + 0.05, cy: 0.125 },
	});
	function saveSteps(video: string, secondMs: number, x: number) {
		const steps = [click("a", 1000, x), click("b", secondMs, 0.5)];
		fs.writeFileSync(agentStepsPath(video), JSON.stringify({ version: 2, steps }));
	}

	const editor = {
		clipRegions: [{ id: "clip-1", startMs: 0, endMs: 6000, speed: 1 }],
		zoomRegions: [
			{
				id: "zoom-1",
				startMs: 500,
				endMs: 1800,
				depth: 3,
				focus: { cx: 0.85, cy: 0.12 },
				focusSpace: "source",
				mode: "manual",
			},
		],
		wallpaper: "/wallpapers/one.jpg",
	};
	const build = (extra: object = {}, project: object = {}) =>
		createNextTake({
			project: { version: 2, videoPath: old, editor: { ...editor, ...extra }, ...project },
			name: "Demo",
			directory: path.join(dir, "Projects"),
			videoPath: now,
		});
	const read = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));

	it("has the old edits at the new places, and its own report", async () => {
		const before = fs.readFileSync(old);
		const { projectPath, report } = await build();
		expect(path.basename(projectPath)).toBe("Demo (take 2).showrun");
		const project = read(projectPath);
		expect(project).toMatchObject({ version: "3", videoPath: now });
		expect(project.projectId).toMatch(/^[\da-f-]{36}$/);
		expect(project.editor.wallpaper).toBe("/wallpapers/one.jpg");
		expect(project.editor.zoomRegions[0].focus.cx).toBeCloseTo(0.15);
		// The menu opened at 1.2 s. After that nothing moved, so 3 s are cut out there.
		const [first, second] = project.editor.clipRegions;
		expect(first).toMatchObject({ startMs: 0 });
		expect(second.sourceStartMs - first.endMs).toBe(3000);
		expect(first.endMs).toBeGreaterThan(1200);
		expect(second.endMs).toBe(6000);

		expect(report.from).toBe("Demo");
		expect(report.notes.map(({ text }) => text)).toContain(
			"3.0 seconds of extra waiting are left out.",
		);
		expect(read(agentStepsPath(now))).toMatchObject({ reshot: report });
		expect(read(agentStepsPath(now)).still.length).toBeGreaterThan(0);
		expect(fs.readFileSync(old).equals(before)).toBe(true);

		// Another one doesn't replace it.
		const again = await build();
		expect(path.basename(again.projectPath)).toBe("Demo (take 3).showrun");
	});

	it("shows one pointer, whichever take has the system's own in its picture", async () => {
		const inPicture = (video: string) =>
			fs.writeFileSync(
				video.replace(".mp4", ".recordly-session.json"),
				JSON.stringify({ version: 2, hideOverlayCursorByDefault: true }),
			);
		const shown = async (showCursor: boolean) =>
			read((await build({ showCursor })).projectPath).editor.showCursor;
		expect([await shown(true), await shown(false)]).toEqual([true, false]);
		inPicture(now);
		expect(await shown(true)).toBe(false);
		// Then it is up to the person again.
		inPicture(old);
		expect([await shown(true), await shown(false)]).toEqual([true, false]);
		fs.rmSync(now.replace(".mp4", ".recordly-session.json"));
		expect(await shown(false)).toBe(true);
	});

	it("brings the voice along, split where it paused", async () => {
		fs.copyFileSync(path.join(films, "voice.wav"), path.join(dir, "old.mic.wav"));
		// The app is faster this time: the second click comes a second earlier.
		film(now, 5, 1200);
		saveSteps(now, 3000, 0.8);
		const { projectPath, report } = await build();
		const { audioRegions } = read(projectPath).editor;
		expect(audioRegions).toHaveLength(2);
		expect(audioRegions[0]).toMatchObject({
			audioPath: path.join(dir, "old.mic.wav"),
			startMs: 0,
			sourceStartMs: 0,
		});
		// What was said at 4 s, with the second click, is heard at 3 s now.
		const { startMs, sourceStartMs } = audioRegions[1];
		expect(4000 - sourceStartMs + startMs).toBeGreaterThan(2950);
		expect(4000 - sourceStartMs + startMs).toBeLessThan(3050);
		expect(report.notes.map(({ text }) => text)).toContain(
			"Your voice from the last take is in the new video.",
		);
	});

	it("says when the old recording had a sound that is missing now", async () => {
		fs.copyFileSync(path.join(films, "loud.mp4"), old);
		const { report } = await build();
		expect(report.notes[0]).toMatchObject({ about: "sound", check: true });
	});

	it("keeps the unit of a version 1 project's round corners", async () => {
		const { projectPath } = await build({ borderRadius: 12 }, { version: 1 });
		expect(read(projectPath)).toMatchObject({ version: 1, editor: { borderRadius: 12 } });
	});

	it("needs steps from both takes, and a project it can read", async () => {
		fs.rmSync(agentStepsPath(old));
		await expect(build()).rejects.toThrow("no steps for old.mp4");
		await expect(build({}, { version: 9 })).rejects.toThrow("damaged");
		fs.rmSync(old);
		await expect(build()).rejects.toThrow("ENOENT");
		expect(fs.existsSync(path.join(dir, "Projects"))).toBe(false);
	});
});
