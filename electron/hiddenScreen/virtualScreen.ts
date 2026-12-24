import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { findProgram } from "../agent/desktopControl";

// A screen that nobody sees: an X server that draws into memory, with a small
// window manager, because apps get no keyboard and no place without one.

export type ScreenSize = { width: number; height: number };

export type VirtualScreen = {
	/** What an app needs to open there. */
	env: Record<string, string>;
	/** The program that is the screen. */
	pid?: number;
	/** Resolves when the screen is gone, however that happened. */
	ended: Promise<void>;
	stop(): Promise<void>;
};

/** Variables that would send an app to the person's own screen. */
export const OWN_SCREEN_VARIABLES = [
	"WAYLAND_DISPLAY",
	"WAYLAND_SOCKET",
	"HYPRLAND_INSTANCE_SIGNATURE",
	"SWAYSOCK",
	"XDG_CURRENT_DESKTOP",
	"DESKTOP_SESSION",
];

const START_TIMEOUT_MS = 10_000;
export const SCREEN_FOLDER = "showrun-screen-";

/** Window managers that work alone and keep out of the picture, with how to start them. */
const WINDOW_MANAGERS: [program: string, ...args: string[]][] = [
	["openbox", "--sm-disable"],
	["icewm", "--notray"],
	["matchbox-window-manager"],
	["xfwm4", "--compositor=off", "--sm-client-disable"],
	["metacity", "--sm-disable", "--no-composite"],
	["marco", "--sm-disable", "--no-composite"],
];

const findWindowManager = (env: NodeJS.ProcessEnv) =>
	WINDOW_MANAGERS.find(([program]) => findProgram(program, env));

/** What is still to be installed, in words that say how. Null when everything is there. */
export function whatIsMissing(env: NodeJS.ProcessEnv = process.env): string | null {
	const missing = [
		...(findProgram("Xvfb", env) ? [] : ["Xvfb"]),
		...(findWindowManager(env) ? [] : ["openbox"]),
		...(findProgram("xdotool", env) ? [] : ["xdotool"]),
	];
	if (!missing.length) return null;
	return `The hidden screen needs ${missing.join(" and ")}. Ask the user to install it, on Debian and Ubuntu with "sudo apt install xvfb openbox xdotool".`;
}

/** The file with the word that lets programs in. It is for any screen number, which isn't known yet. */
function authorityFile(cookie: Buffer) {
	const field = (data: Buffer) => {
		const length = Buffer.alloc(2);
		length.writeUInt16BE(data.length);
		return Buffer.concat([length, data]);
	};
	const anyComputer = Buffer.from([0xff, 0xff]);
	return Buffer.concat([
		anyComputer,
		field(Buffer.alloc(0)),
		field(Buffer.alloc(0)),
		field(Buffer.from("MIT-MAGIC-COOKIE-1")),
		field(cookie),
	]);
}

/** The number that the X server chose, once it can be used. */
function readNumber(from: Readable, server: ChildProcess): Promise<string> {
	return new Promise((resolve, reject) => {
		let said = "";
		const fail = () => reject(new Error("The hidden screen could not start."));
		const timer = setTimeout(fail, START_TIMEOUT_MS);
		server.once("error", fail);
		server.once("exit", fail);
		from.on("data", (chunk: Buffer) => {
			said += chunk.toString();
			const number = /^(\d+)\n/.exec(said)?.[1];
			if (!number) return;
			clearTimeout(timer);
			server.off("exit", fail);
			resolve(number);
		});
	});
}

const hasEnded = ({ exitCode, signalCode }: ChildProcess) =>
	exitCode !== null || signalCode !== null;

export async function startVirtualScreen(
	{ width, height }: ScreenSize,
	env: NodeJS.ProcessEnv = process.env,
): Promise<VirtualScreen> {
	const missing = whatIsMissing(env);
	const manager = findWindowManager(env);
	if (missing || !manager) throw new Error(missing ?? "There is no window manager.");
	const folder = await fs.mkdtemp(path.join(os.tmpdir(), SCREEN_FOLDER));
	const authority = path.join(folder, "Xauthority");
	await fs.writeFile(authority, authorityFile(randomBytes(16)), { mode: 0o600 });
	const server = spawn(
		"Xvfb",
		[
			...["-displayfd", "3", "-screen", "0", `${width}x${height}x24`],
			...["-auth", authority, "-nolisten", "tcp", "-noreset"],
		],
		{ env, stdio: ["ignore", "ignore", "ignore", "pipe"] },
	);
	const ended = new Promise<void>((resolve) => {
		server.once("exit", () => resolve());
		server.once("error", () => resolve());
	});
	void ended.then(() => fs.rm(folder, { recursive: true, force: true }));
	const stop = async () => {
		if (!hasEnded(server)) server.kill();
		await ended;
	};
	try {
		const number = await readNumber(server.stdio[3] as Readable, server);
		const screenEnv = {
			DISPLAY: `:${number}`,
			XAUTHORITY: authority,
			XDG_SESSION_TYPE: "x11",
			GDK_BACKEND: "x11",
			QT_QPA_PLATFORM: "xcb",
			SDL_VIDEODRIVER: "x11",
			ELECTRON_OZONE_PLATFORM_HINT: "x11",
		};
		const [program, ...args] = manager;
		// It ends by itself when the screen is gone.
		spawn(program, args, { env: onScreen(env, screenEnv), stdio: "ignore" }).once(
			"error",
			() => void stop(),
		);
		return { env: screenEnv, pid: server.pid, ended, stop };
	} catch (error) {
		await stop();
		throw error;
	}
}

/** The variables of a program that opens on the hidden screen. */
export function onScreen(
	env: NodeJS.ProcessEnv,
	screenEnv: Record<string, string>,
): NodeJS.ProcessEnv {
	const kept = { ...env, ...screenEnv };
	for (const name of OWN_SCREEN_VARIABLES) delete kept[name];
	return kept;
}
