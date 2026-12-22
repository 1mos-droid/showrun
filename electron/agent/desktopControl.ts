import fs from "node:fs";
import path from "node:path";
import type { DesktopControlStatus } from "../../src/shared/desktopControl";
import {
	AGENT_CONTROL_PATHS,
	type AgentRecordingControl,
	agentControlPort,
	DEFAULT_AGENT_CONTROL_PORT,
	startAgentControlServer,
} from "./agentControlServer";

// Desktop control as a switch in Connect agents instead of a start-up
// variable. Turning it on starts the local server; agents connected through
// Connect agents then see desktop_* tools without any setup of their own.

export const DESKTOP_CONTROL_SETTING = "showrun.desktopControl";

/** Programs desktop control uses; Tesseract is only for reading text. */
export const DESKTOP_CONTROL_PROGRAMS = ["grim", "ydotool", "wtype", "tesseract"] as const;

export function findProgram(name: string, env: NodeJS.ProcessEnv = process.env): boolean {
	for (const dir of (env.PATH ?? "").split(path.delimiter)) {
		if (!dir) continue;
		try {
			fs.accessSync(path.join(dir, name), fs.constants.X_OK);
			return true;
		} catch {
			// Not in this folder.
		}
	}
	return false;
}

export function isDesktopControlSupported(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
) {
	return platform === "linux" && Boolean(env.HYPRLAND_INSTANCE_SIGNATURE?.trim());
}

/** LM Studio's mcp.json entry for the lite tool set. */
export function lmStudioConfig(liteUrl: string, token: string): string {
	return JSON.stringify(
		{
			mcpServers: {
				showrun: { url: liteUrl, headers: { Authorization: `Bearer ${token}` } },
			},
		},
		null,
		2,
	);
}

export function createDesktopControl(options: {
	configPath: string;
	recording: AgentRecordingControl;
	readSetting: (key: string) => unknown;
	writeSetting: (key: string, value: unknown) => unknown;
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	start?: typeof startAgentControlServer;
}) {
	const env = options.env ?? process.env;
	const start = options.start ?? startAgentControlServer;
	let stop: (() => Promise<void>) | null = null;
	let error: string | undefined;
	let changing: Promise<unknown> = Promise.resolve();

	// The start-up variable still works, and its port wins when given.
	const forced = () => {
		const value = env.SHOWRUN_AGENT_CONTROL ?? env.RECORDLY_AGENT_CONTROL;
		try {
			return agentControlPort(value);
		} catch {
			return null;
		}
	};
	const enabled = () =>
		forced() !== null || options.readSetting(DESKTOP_CONTROL_SETTING) === true;

	async function turnOn() {
		if (stop) return;
		error = undefined;
		try {
			stop = await start({
				configPath: options.configPath,
				recording: options.recording,
				env,
				port: forced() ?? DEFAULT_AGENT_CONTROL_PORT,
			});
			if (!stop) error = "Desktop control needs a Hyprland session.";
		} catch (failure) {
			error = failure instanceof Error ? failure.message : String(failure);
		}
	}

	async function turnOff() {
		const current = stop;
		stop = null;
		await current?.();
	}

	function status(): DesktopControlStatus {
		const supported = isDesktopControlSupported(env, options.platform);
		const missing = supported
			? DESKTOP_CONTROL_PROGRAMS.filter((program) => !findProgram(program, env))
			: [];
		let local: DesktopControlStatus["local"];
		if (stop) {
			try {
				const { url, token } = JSON.parse(fs.readFileSync(options.configPath, "utf8"));
				const liteUrl = new URL(AGENT_CONTROL_PATHS.lite, url).toString();
				local = { liteUrl, lmStudio: lmStudioConfig(liteUrl, token) };
			} catch {
				// The server writes this file before it listens; a missing one means no copy button.
			}
		}
		return {
			supported,
			enabled: enabled(),
			running: stop !== null,
			forced: forced() !== null,
			missing,
			...(local ? { local } : {}),
			...(error ? { error } : {}),
		};
	}

	/** Turns desktop control on or off, or just reports with no argument. */
	function apply(next?: boolean): Promise<DesktopControlStatus> {
		const run = changing.then(async () => {
			if (next === undefined) return status();
			if (!isDesktopControlSupported(env, options.platform) && next) {
				return {
					...status(),
					error: "Desktop control works on Linux with Hyprland for now.",
				};
			}
			options.writeSetting(DESKTOP_CONTROL_SETTING, next);
			if (next || forced() !== null) await turnOn();
			else await turnOff();
			return status();
		});
		changing = run.catch(() => undefined);
		return run;
	}

	async function init() {
		if (enabled() && isDesktopControlSupported(env, options.platform)) await turnOn();
	}

	return { init, apply, status, stop: turnOff };
}
