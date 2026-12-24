import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readOutput } from "../script/outputs";
import { checkProject } from "./renderProject";

vi.mock("electron", () => ({
	app: { getPath: () => os.tmpdir(), isPackaged: false },
	ipcMain: { on: () => undefined, handle: () => undefined },
}));

describe("checkProject", () => {
	let folder: string;
	beforeEach(async () => {
		folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "showrun-cli-")));
	});
	afterEach(() => fs.rm(folder, { recursive: true, force: true }));

	const project = async (editor: object, files: string[]) => {
		for (const file of files) await fs.writeFile(path.join(folder, file), "x");
		const file = path.join(folder, "demo.showrun");
		await fs.writeFile(
			file,
			JSON.stringify({ version: 2, projectId: "p", videoPath: "take.mp4", editor }),
		);
		return file;
	};
	const video = [readOutput({ file: "demo.mp4" })];
	const guide = [readOutput({ file: "guide/" })];
	const music = { audioRegions: [{ audioPath: "/elsewhere/music.mp3" }] };

	it("finds the files next to the project", async () => {
		const file = await project(music, ["take.mp4", "music.mp3"]);
		expect(await checkProject(file, video)).toBe(file);
	});

	it.each([
		["the recording", {}, [], video, "The recording of this project is gone: take.mp4"],
		["music", music, ["take.mp4"], video, "A file of this project is gone: music.mp3"],
		[
			"a voice",
			{ audioTracks: [{ sourcePath: "voice.wav" }, { sourcePath: null }] },
			["take.mp4"],
			video,
			"A file of this project is gone: voice.wav",
		],
		[
			"the webcam",
			{ webcam: { enabled: true, sourcePath: "/gone/me.webm" } },
			["take.mp4"],
			guide,
			"A file of this project is gone: me.webm",
		],
	])("misses %s before anything is drawn", async (_, editor, files, outputs, message) => {
		await expect(checkProject(await project(editor, files), outputs)).rejects.toThrow(message);
	});

	it("doesn't need sounds for pictures, or a webcam that is off", async () => {
		const webcam = { enabled: false, sourcePath: "/gone/me.webm" };
		const file = await project({ ...music, webcam }, ["take.mp4"]);
		expect(await checkProject(file, guide)).toBe(file);
	});

	it("says when there is no project", async () => {
		await expect(checkProject(path.join(folder, "gone.showrun"), video)).rejects.toThrow(
			"There is no project",
		);
		const file = path.join(folder, "other.showrun");
		await fs.writeFile(file, "{}");
		await expect(checkProject(file, video)).rejects.toThrow("isn't a Showrun project.");
	});
});
