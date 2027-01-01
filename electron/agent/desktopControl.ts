import fs from "node:fs";
import path from "node:path";
import type { DesktopControlStatus } from "../../src/shared/desktopControl";
import type { HiddenScreen } from "../hiddenScreen/hiddenScreen";
import type { LivePhone } from "../phone/livePhone";
import {
	AGENT_CONTROL_PATHS,
	agentControlPort,
	DEFAULT_AGENT_CONTROL_PORT,
	startAgentControlServer,
} from "./agentControlServer";
import { DESKTOP_PROGRAMS, type DesktopKind, desktopKind } from "./desktopKind";
import type { AgentDesktop } from "./electronDesktop";
import type { FilmService } from "./filmTools";
import type { AgentRecordingControl } from "./recordingControl";
import type { ShootService } from "./shootTools";

// Desktop control as a switch in Connect agents instead of a start-up
// variable. Turning it on starts the local server; agents connected through
// Connect agents then see desktop_* tools without any setup of their own.

export const DESKTOP_CONTROL_SETTING = "showrun.desktopControl";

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
	return desktopKind(env, platform) !== "other";
}

/** Why the switch cannot be used here, in words for the person. */
export function unsupportedReason(kind: DesktopKind): string | undefined {
	if (kind === "other") return "Desktop control doesn't work on this system yet.";
	return undefined;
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
	/** The desktop agents control; Hyprland's own when not given. */
	createDesktop?: () => AgentDesktop | null;
	/** Shoots demos again, for agents and for the button. */
	shoot?: ShootService;
	/** Makes launch films of demos. */
	film?: FilmService;
	/** A screen for agents alone. */
	hidden?: HiddenScreen;
	/** A built-in phone for agents. */
	phone?: LivePhone;
	/** Whether other people see the person's screen right now. */
	isLive?: () => boolean;
}) {
	const env = options.env ?? process.env;
	const platform = options.platform ?? process.platform;
	const start = options.start ?? startAgentControlServer;
	const kind = () => desktopKind(env, platform);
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
				createDesktop: options.createDesktop,
				...(options.shoot ? { shoot: options.shoot } : {}),
				...(options.film ? { film: options.film } : {}),
				...(options.hidden ? { hidden: options.hidden } : {}),
				...(options.phone ? { phone: options.phone } : {}),
				...(options.isLive ? { isLive: options.isLive } : {}),
			});
			if (!stop) error = unsupportedReason(kind()) ?? "Desktop control could not start here.";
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
		const desktop = kind();
		const supported = isDesktopControlSupported(env, platform);
		const exe = platform === "win32" ? ".exe" : "";
		const missing = DESKTOP_PROGRAMS[desktop].filter(
			(program) => !findProgram(program + exe, env),
		);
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
		const reason = unsupportedReason(desktop);
		return {
			supported,
			desktop,
			...(reason ? { unsupported: reason } : {}),
			enabled: enabled(),
			running: stop !== null,
			forced: forced() !== null,
			missing,
			...(options.hidden?.state() === "open" ? { hasHiddenScreen: true } : {}),
			...(local ? { local } : {}),
			...(error ? { error } : {}),
		};
	}

	/** Turns desktop control on or off, or just reports with no argument. */
	function apply(next?: boolean): Promise<DesktopControlStatus> {
		const run = changing.then(async () => {
			if (next === undefined) return status();
			if (next && !isDesktopControlSupported(env, platform))
				return { ...status(), error: unsupportedReason(kind()) };
			options.writeSetting(DESKTOP_CONTROL_SETTING, next);
			if (next || forced() !== null) await turnOn();
			else await turnOff();
			return status();
		});
		changing = run.catch(() => undefined);
		return run;
	}

	async function init() {
		if (enabled() && isDesktopControlSupported(env, platform)) await turnOn();
	}

	return { init, apply, status, stop: turnOff };
}
