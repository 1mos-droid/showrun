import path from "node:path";
import { describe, expect, it } from "vitest";
import { type Command, readCommandLine, readProjectFile } from "./commandLine";

const read = (line: string) => readCommandLine(line.split(" "));
const why = (line: string) => (read(line) as Extract<Command, { do: "nothing" }>).why;
const video = { kind: "video", size: "1080p", fps: 30 };

describe("readCommandLine", () => {
	it.each([
		"",
		"demo.showrun",
		"--no-sandbox",
		"--no-sandbox showrun://open",
		"shot",
	])("only opens Showrun for %j", (line) => {
		expect(read(line)).toBeNull();
	});

	it("shoots a script", () => {
		expect(read("shoot demo.yaml")).toEqual({
			do: "shoot",
			script: "demo.yaml",
			isCheck: false,
			outputs: [],
			isVerbose: false,
		});
		expect(read("--no-sandbox shoot demo.yaml out.mp4 --out=dist --verbose")).toEqual({
			do: "shoot",
			script: "demo.yaml",
			isCheck: false,
			outputs: [{ ...video, file: "out.mp4" }],
			folder: "dist",
			isVerbose: true,
		});
		expect(read("shoot --check demo.yaml")).toMatchObject({
			script: "demo.yaml",
			isCheck: true,
		});
	});

	it("gives each file the options that fit it", () => {
		expect(
			readCommandLine([
				...["render", "demo.showrun", "a.mp4", "b/", "--size", "4k", "--title", "How to"],
			]),
		).toEqual({
			do: "render",
			project: "demo.showrun",
			outputs: [
				{ ...video, file: "a.mp4", size: "4k" },
				{ kind: "guide", file: "b", title: "How to" },
			],
			isVerbose: false,
		});
	});

	it("writes a guide", () => {
		const guide = { do: "render", outputs: [{ kind: "guide", file: "help/guide" }] };
		expect(read("guide demo.showrun help/guide")).toMatchObject(guide);
		expect(read("guide demo.showrun help/guide/")).toMatchObject(guide);
	});

	it.each(["help", "--help", "shoot --help", "shoot demo.yaml -h"])("helps with %s", (line) => {
		expect(read(line)?.do).toBe("help");
	});

	it("tells its version", () => {
		expect(read("--version")?.do).toBe("version");
		expect(read("version")?.do).toBe("version");
	});

	it("knows the check of live mode, which its help doesn't mention", () => {
		expect(read("live-check")).toEqual({ do: "liveCheck", isVerbose: false });
	});

	it.each([
		["shoot", "Which script?"],
		["render demo.showrun", "Which project, and which files?"],
		["guide demo.showrun", "Which project, and which folder?"],
		["shoot demo.yaml --fast", "doesn't know the option --fast"],
		["shoot demo.yaml --out", "--out needs a value"],
		["render demo.showrun demo.avi", 'can\'t make "demo.avi"'],
		["render demo.showrun demo.mp4 --fps 15", "Choose 24, 30, 60"],
		["render demo.showrun guide/ --size 4k", "--size fits none of the files"],
		["shoot demo.yaml demo.mp4 --check", "It makes no files"],
	])("says what is wrong with %j", (line, message) => {
		expect(why(line)).toContain(message);
	});
});

describe("readProjectFile", () => {
	it("finds the project to open", () => {
		expect(readProjectFile(["--no-sandbox", "docs/My demo.showrun"])).toBe(
			"docs/My demo.showrun",
		);
	});

	it.each([
		"",
		"demo.yaml",
		"showrun://open",
		"--inspect",
		"a.b/showrun",
	])("leaves out %j", (line) => {
		expect(readProjectFile([line])).toBeNull();
	});
});

describe("showrun film", () => {
	const size = { width: 1920, height: 1080, fps: 30 };

	it("drafts, looks and makes, by the kinds of the files", () => {
		expect(readCommandLine(["film", "demo.showrun", "film.yaml"])).toEqual({
			do: "draftFilm",
			project: "demo.showrun",
			film: "film.yaml",
			isVerbose: false,
		});
		expect(readCommandLine(["film", "film.yaml", "film.png"])).toMatchObject({
			do: "film",
			film: "film.yaml",
			file: "film.png",
			size,
		});
		expect(
			readCommandLine([
				"film",
				"film.yaml",
				"film.mp4",
				"--size",
				"720p",
				"--fps=60",
				"--out",
				"out",
			]),
		).toMatchObject({
			file: path.join("out", "film.mp4"),
			size: { width: 1280, height: 720, fps: 60 },
		});
	});

	it.each([
		[["film"], "Which film"],
		[["film", "film.yaml"], "Which film"],
		[["film", "film.mp4", "film.yaml"], "Which film"],
		[["film", "film.yaml", "film.gif"], "Which film"],
		[["film", "film.yaml", "film.mp4", "--title", "x"], "--title fits none"],
		[["film", "film.yaml", "film.png", "--fps", "30"], "--fps fits none"],
		[["film", "demo.showrun", "film.yaml", "--size", "4k"], "--size fits a video"],
		[["film", "film.yaml", "film.mp4", "--size", "8k"], "isn't a video size"],
		[["film", "film.yaml", "film.mp4", "--check"], "--check only plays"],
	])("says what is wrong with %j", (args, why) => {
		expect(readCommandLine(args)).toMatchObject({
			do: "nothing",
			why: expect.stringContaining(why),
		});
	});
});
