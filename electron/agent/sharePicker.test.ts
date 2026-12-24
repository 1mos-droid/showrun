import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readShareRecord } from "../ipc/cursor/hyprlandShare";
import {
	clearPendingSelection,
	configurePicker,
	installPickerScript,
	isPickerConfigured,
	pendingSelectionPath,
	SELECTION_LIFETIME_S,
	selectionLine,
	writePendingSelection,
	xdphConfigPath,
} from "./sharePicker";

let dir: string;
let env: NodeJS.ProcessEnv;
let script: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "share-picker-"));
	env = { XDG_RUNTIME_DIR: dir, XDG_CONFIG_HOME: path.join(dir, "config") };
	script = installPickerScript(path.join(dir, "userData"));
	// A stand-in for the picker Hyprland normally opens.
	const bin = path.join(dir, "fallback-bin");
	fs.mkdirSync(bin);
	fs.writeFileSync(
		path.join(bin, "hyprland-share-picker"),
		"#!/bin/sh\necho '[SELECTION]/screen:ASKED-THE-PERSON'\n",
		{ mode: 0o755 },
	);
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const runPicker = (windowList = "") =>
	execFileSync("sh", [script], {
		encoding: "utf8",
		env: {
			PATH: `${path.join(dir, "fallback-bin")}:${process.env.PATH}`,
			XDG_RUNTIME_DIR: dir,
			XDPH_WINDOW_SHARING_LIST: windowList,
		},
	}).trim();

describe("Showrun's share picker", () => {
	it("opens the normal picker when no agent asked for anything", () => {
		expect(runPicker()).toBe("[SELECTION]/screen:ASKED-THE-PERSON");
	});

	it("answers with the chosen screen for the video and cursor sessions, then steps aside", () => {
		writePendingSelection({ kind: "screen", monitor: "DP-1" }, env);
		expect(runPicker()).toBe("[SELECTION]/screen:DP-1");
		expect(runPicker()).toBe("[SELECTION]/screen:DP-1");
		expect(runPicker()).toBe("[SELECTION]/screen:ASKED-THE-PERSON");
		expect(fs.existsSync(pendingSelectionPath(env))).toBe(false);
	});

	it("answers with a part of a screen, and notes it for the pointer", () => {
		const area = { x: 10, y: 20, width: 640, height: 360 };
		const started = Date.now() - 1000;
		writePendingSelection({ kind: "region", monitor: "DP-1", ...area }, env);
		expect(runPicker()).toBe("[SELECTION]/region:DP-1@10,20,640,360");
		expect(readShareRecord(started, env)).toEqual({ kind: "region", monitor: "DP-1", ...area });
	});

	it("finds the portal handle of the chosen window", () => {
		writePendingSelection({ kind: "window", address: "0x17" }, env);
		const windows = "41[HC>]kitty[HT>]shell[HE>]5[HA>]42[HC>]firefox[HT>]Docs [HE>]23[HA>]";
		expect(runPicker(windows)).toBe("[SELECTION]/window:42");
	});

	it("asks the person when the chosen window has closed", () => {
		writePendingSelection({ kind: "window", address: "0x17" }, env);
		expect(runPicker("41[HC>]kitty[HT>]shell[HE>]5[HA>]")).toBe(
			"[SELECTION]/screen:ASKED-THE-PERSON",
		);
	});

	it("ignores a choice that has expired or was withdrawn", () => {
		writePendingSelection(
			{ kind: "screen", monitor: "DP-1" },
			env,
			Date.now() - (SELECTION_LIFETIME_S + 5) * 1000,
		);
		expect(runPicker()).toBe("[SELECTION]/screen:ASKED-THE-PERSON");
		writePendingSelection({ kind: "screen", monitor: "DP-1" }, env);
		clearPendingSelection(env);
		expect(runPicker()).toBe("[SELECTION]/screen:ASKED-THE-PERSON");
	});

	it("notes what the person picked, so the pointer can be followed inside it", () => {
		const started = Date.now() - 1000;
		const pick = (line: string, windows = "") => {
			fs.writeFileSync(
				path.join(dir, "fallback-bin", "hyprland-share-picker"),
				`#!/bin/sh\necho 'qt: some log line'\necho '${line}'\n`,
				{ mode: 0o755 },
			);
			return runPicker(windows);
		};
		expect(pick("[SELECTION]r/region:DP-1@10,20,640,360")).toBe(
			"qt: some log line\n[SELECTION]r/region:DP-1@10,20,640,360",
		);
		expect(readShareRecord(started, env)).toEqual({
			kind: "region",
			monitor: "DP-1",
			x: 10,
			y: 20,
			width: 640,
			height: 360,
		});
		const windows = "41[HC>]kitty[HT>]shell[HE>]5[HA>]42[HC>]firefox[HT>]Docs [HE>]23[HA>]";
		pick("[SELECTION]/window:42", windows);
		expect(readShareRecord(started, env)).toEqual({ kind: "window", address: "0x17" });
	});

	it("notes an agent's choice too, and nothing when the person cancels", () => {
		const started = Date.now() - 1000;
		writePendingSelection({ kind: "window", address: "0x17" }, env);
		runPicker("42[HC>]firefox[HT>]Docs [HE>]23[HA>]");
		expect(readShareRecord(started, env)).toEqual({ kind: "window", address: "0x17" });
		fs.rmSync(path.join(dir, "showrun", "last-share-selection"));
		clearPendingSelection(env);
		fs.writeFileSync(
			path.join(dir, "fallback-bin", "hyprland-share-picker"),
			"#!/bin/sh\nexit 1\n",
			{
				mode: 0o755,
			},
		);
		expect(() => runPicker()).toThrow();
		expect(readShareRecord(started, env)).toBeNull();
	});

	it("refuses names that could inject another selection", () => {
		expect(() => selectionLine({ kind: "screen", monitor: "DP-1\n[SELECTION]/x" })).toThrow();
		expect(() => selectionLine({ kind: "window", address: "12; rm -rf" })).toThrow();
		const outside = { x: -5, y: 0, width: 100, height: 100 };
		expect(() => selectionLine({ kind: "region", monitor: "DP-1", ...outside })).toThrow();
	});
});

describe("configurePicker", () => {
	it("adds the picker to an existing screencopy block and keeps a backup", () => {
		const config = xdphConfigPath(env);
		fs.mkdirSync(path.dirname(config), { recursive: true });
		fs.writeFileSync(config, "screencopy {\n    max_fps = 60\n}\n");
		const result = configurePicker(script, env);
		expect(result.changed).toBe(true);
		expect(fs.readFileSync(config, "utf8")).toBe(
			`screencopy {\n    custom_picker_binary = ${script}\n    max_fps = 60\n}\n`,
		);
		expect(fs.readFileSync(`${config}.showrun-backup`, "utf8")).toContain("max_fps = 60");
		expect(isPickerConfigured(script, env)).toBe(true);
		expect(configurePicker(script, env).changed).toBe(false);
	});

	it("creates the config when there is none", () => {
		configurePicker(script, env);
		expect(fs.readFileSync(xdphConfigPath(env), "utf8")).toBe(
			`screencopy {\n    custom_picker_binary = ${script}\n}\n`,
		);
	});

	it("leaves another custom picker alone", () => {
		const config = xdphConfigPath(env);
		fs.mkdirSync(path.dirname(config), { recursive: true });
		fs.writeFileSync(
			config,
			"screencopy {\n    custom_picker_binary = /usr/bin/my-picker\n}\n",
		);
		expect(() => configurePicker(script, env)).toThrow("already uses another picker");
		expect(isPickerConfigured(script, env)).toBe(false);
	});
});

describe("withdrawing a choice", () => {
	it("removes only the choice it was given, never a newer one", () => {
		const first = writePendingSelection({ kind: "screen", monitor: "eDP-1" }, env);
		const second = writePendingSelection({ kind: "screen", monitor: "HDMI-A-1" }, env);
		// The first recording's timer fires after the second recording chose a screen.
		clearPendingSelection(env, first);
		expect(fs.readFileSync(pendingSelectionPath(env), "utf8")).toContain("HDMI-A-1");
		clearPendingSelection(env, second);
		expect(fs.existsSync(pendingSelectionPath(env))).toBe(false);
	});

	it("keeps the choice's id when the picker uses it up, and writes the file whole", () => {
		const id = writePendingSelection({ kind: "screen", monitor: "eDP-1" }, env);
		runPicker();
		const left = fs.readFileSync(pendingSelectionPath(env), "utf8");
		expect(left).toContain("uses=1");
		expect(left).toContain(`id=${id}`);
		expect(fs.readdirSync(path.dirname(pendingSelectionPath(env)))).not.toContainEqual(
			expect.stringMatching(/agent-share-selection\.\d+$/),
		);
		clearPendingSelection(env, id);
		expect(fs.existsSync(pendingSelectionPath(env))).toBe(false);
	});
});

describe("reading xdph.conf", () => {
	const write = (text: string) => {
		fs.mkdirSync(path.dirname(xdphConfigPath(env)), { recursive: true });
		fs.writeFileSync(xdphConfigPath(env), text);
	};

	it("ignores a comment after the path", () => {
		write(`screencopy {\n    custom_picker_binary = ${script}   # Showrun\n}\n`);
		expect(isPickerConfigured(script, env)).toBe(true);
		expect(configurePicker(script, env).changed).toBe(false);
	});

	it("reads the flat screencopy:custom_picker_binary form", () => {
		write(`screencopy:custom_picker_binary = ${script}\n`);
		expect(isPickerConfigured(script, env)).toBe(true);
	});

	it("reads a # written as ## in the path", () => {
		const odd = path.join(dir, "a#b", "showrun-share-picker");
		write(`screencopy {\n    custom_picker_binary = ${odd.replace(/#/g, "##")}\n}\n`);
		expect(isPickerConfigured(odd, env)).toBe(true);
	});

	it("swaps the development build's picker for the installed one in place", () => {
		const dev = path.join(dir, "Showrun-dev", "bin", "showrun-share-picker");
		write(`screencopy {\n    max_fps = 60\n    custom_picker_binary = ${dev} # mine\n}\n`);
		const result = configurePicker(script, env);
		expect(result.changed).toBe(true);
		const updated = fs.readFileSync(xdphConfigPath(env), "utf8");
		expect(updated).toBe(
			`screencopy {\n    max_fps = 60\n    custom_picker_binary = ${script} # mine\n}\n`,
		);
		expect(isPickerConfigured(script, env)).toBe(true);
	});
});
