import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createDesktopControl,
	DESKTOP_CONTROL_SETTING,
	findProgram,
	isDesktopControlSupported,
	lmStudioConfig,
} from "./desktopControl";

const recording = { isRecording: () => false, requestStart: () => false, requestStop: () => {} };

describe("desktop control switch", () => {
	let dir: string;
	let settings: Record<string, unknown>;
	let env: NodeJS.ProcessEnv;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-control-"));
		settings = {};
		const bin = path.join(dir, "bin");
		fs.mkdirSync(bin);
		for (const program of ["grim", "wtype"])
			fs.writeFileSync(path.join(bin, program), "#!/bin/sh\n", { mode: 0o755 });
		env = { HYPRLAND_INSTANCE_SIGNATURE: "test", PATH: bin };
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	function make(start = vi.fn()) {
		const configPath = path.join(dir, "agent-control.json");
		start.mockImplementation(async () => {
			fs.writeFileSync(
				configPath,
				JSON.stringify({ url: "http://127.0.0.1:47615/mcp", token: "t".repeat(43) }),
			);
			return async () => undefined;
		});
		const control = createDesktopControl({
			configPath,
			recording,
			env,
			platform: "linux",
			readSetting: (key) => settings[key] ?? null,
			writeSetting: (key, value) => {
				settings[key] = value;
			},
			start,
		});
		return { control, start };
	}

	it("starts off, and turning it on starts the server and remembers the choice", async () => {
		const { control, start } = make();
		await control.init();
		expect(start).not.toHaveBeenCalled();
		expect(await control.apply()).toMatchObject({
			supported: true,
			enabled: false,
			running: false,
		});

		const on = await control.apply(true);
		expect(settings[DESKTOP_CONTROL_SETTING]).toBe(true);
		expect(start).toHaveBeenCalledWith(expect.objectContaining({ port: 47615 }));
		expect(on).toMatchObject({
			enabled: true,
			running: true,
			missing: ["ydotool", "tesseract"],
		});
		expect(on.local?.liteUrl).toBe("http://127.0.0.1:47615/mcp/lite");
		expect(
			JSON.parse(on.local?.lmStudio ?? "{}").mcpServers.showrun.headers.Authorization,
		).toBe(`Bearer ${"t".repeat(43)}`);

		const off = await control.apply(false);
		expect(off).toMatchObject({ enabled: false, running: false });
		expect(off.local).toBeUndefined();
	});

	it("comes back on at start-up when it was left on", async () => {
		settings[DESKTOP_CONTROL_SETTING] = true;
		const { control, start } = make();
		await control.init();
		expect(start).toHaveBeenCalledOnce();
		expect(control.status().running).toBe(true);
	});

	it("keeps the start-up variable working, with its port", async () => {
		env.SHOWRUN_AGENT_CONTROL = "48100";
		const { control, start } = make();
		await control.init();
		expect(start).toHaveBeenCalledWith(expect.objectContaining({ port: 48100 }));
		// The variable keeps it on even when the switch is turned off.
		expect(await control.apply(false)).toMatchObject({ forced: true, running: true });
	});

	it("explains a server that could not start", async () => {
		const start = vi.fn();
		const { control } = make(start);
		start.mockImplementation(async () => {
			throw new Error("Port 47615 is already in use.");
		});
		expect(await control.apply(true)).toMatchObject({
			running: false,
			error: "Port 47615 is already in use.",
		});
	});

	it("works on GNOME and KDE with Wayland through the system's portal", async () => {
		delete env.HYPRLAND_INSTANCE_SIGNATURE;
		env.XDG_SESSION_TYPE = "wayland";
		const { control, start } = make();
		const state = await control.apply(true);
		expect(state).toMatchObject({ supported: true, running: true, desktop: "wayland" });
		expect(state.unsupported).toBeUndefined();
		expect(state.missing).toEqual(["tesseract"]);
		expect(start).toHaveBeenCalledOnce();
	});

	it("stays off where there is no desktop to control", async () => {
		const start = vi.fn();
		const other = createDesktopControl({
			configPath: path.join(dir, "other.json"),
			recording,
			env: {},
			platform: "aix",
			readSetting: () => null,
			writeSetting: () => undefined,
			start,
		});
		expect(await other.apply(true)).toMatchObject({ supported: false, running: false });
		expect(start).not.toHaveBeenCalled();
	});

	it("works on X11 and asks for xdotool there", async () => {
		delete env.HYPRLAND_INSTANCE_SIGNATURE;
		env.XDG_SESSION_TYPE = "x11";
		const { control, start } = make();
		const state = await control.apply(true);
		expect(state).toMatchObject({ supported: true, running: true, desktop: "x11" });
		expect(state.missing).toEqual(["xdotool", "tesseract"]);
		expect(start).toHaveBeenCalledOnce();
	});

	it("works on Windows and macOS with nothing to install but text reading", () => {
		expect(isDesktopControlSupported({}, "win32")).toBe(true);
		expect(isDesktopControlSupported({}, "darwin")).toBe(true);
		expect(isDesktopControlSupported({}, "freebsd")).toBe(false);
		expect(isDesktopControlSupported({ WAYLAND_DISPLAY: "wayland-0" }, "linux")).toBe(true);
		expect(isDesktopControlSupported({ DISPLAY: ":0" }, "linux")).toBe(true);
	});
});

it("finds programs on PATH", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "programs-"));
	try {
		fs.writeFileSync(path.join(dir, "helper"), "", { mode: 0o755 });
		const PATH = [path.join(dir, "missing"), dir].join(path.delimiter);
		expect(findProgram("helper", { PATH })).toBe(true);
		expect(findProgram("no-such-program-here", { PATH })).toBe(false);
		expect(findProgram("helper", {})).toBe(false);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

it("writes LM Studio's mcp.json entry", () => {
	expect(JSON.parse(lmStudioConfig("http://127.0.0.1:1/mcp/lite", "abc"))).toEqual({
		mcpServers: {
			showrun: {
				url: "http://127.0.0.1:1/mcp/lite",
				headers: { Authorization: "Bearer abc" },
			},
		},
	});
});
