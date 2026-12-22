import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

	it("refuses names that could inject another selection", () => {
		expect(() => selectionLine({ kind: "screen", monitor: "DP-1\n[SELECTION]/x" })).toThrow();
		expect(() => selectionLine({ kind: "window", address: "12; rm -rf" })).toThrow();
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
