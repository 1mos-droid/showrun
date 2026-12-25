import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { LiveStatus } from "../../src/shared/live";

// Turns notifications off while someone is live. Every desktop has its own way,
// so first Showrun asks which program shows them.

const run = promisify(execFile);
const ANSWER_WITHIN_MS = 2000;
const TRY_AGAIN_AFTER_MS = 100;
const TRIES = 15;

type Command = [program: string, ...args: string[]];

type Way = {
	isQuiet(): Promise<boolean>;
	/** Undone with the second command. */
	turnOff?: [off: Command, on: Command];
	/** Off for as long as this runs. */
	offWhile?: Command;
};

async function say([program, ...args]: Command) {
	const { stdout } = await run(program, args, { timeout: ANSWER_WITHIN_MS });
	return stdout.trim();
}

const NOTIFICATIONS = [
	"dbus-send",
	"--session",
	"--print-reply=literal",
	`--reply-timeout=${ANSWER_WITHIN_MS}`,
	"--dest=org.freedesktop.Notifications",
	"/org/freedesktop/Notifications",
] satisfies Command;

const BANNERS = ["org.gnome.desktop.notifications", "show-banners"];

/** Mako hides what someone wrote a mode for, so without one there is no way. */
async function findMakoMode() {
	const settings = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
	const text = await fs.readFile(path.join(settings, "mako", "config"), "utf8");
	for (const part of text.split(/^\s*(?=\[)/m)) {
		const mode = /^\[mode="?([\w-]+)"?\]\s*$/m.exec(part)?.[1];
		if (mode && /^\s*invisible\s*=\s*(1|true)\s*$/m.test(part)) return mode;
	}
	return null;
}

/** By the name that the program calls itself. */
const WAYS: Record<string, () => Way | Promise<Way | null>> = {
	dunst: () => ({
		isQuiet: async () => (await say(["dunstctl", "is-paused"])) === "true",
		turnOff: [
			["dunstctl", "set-paused", "true"],
			["dunstctl", "set-paused", "false"],
		],
	}),
	async mako() {
		const mode = await findMakoMode();
		if (!mode) return null;
		return {
			isQuiet: async () => (await say(["makoctl", "mode"])).split(/\s+/).includes(mode),
			turnOff: [
				["makoctl", "mode", "-a", mode],
				["makoctl", "mode", "-r", mode],
			],
		};
	},
	SwayNotificationCenter: () => ({
		isQuiet: async () => (await say(["swaync-client", "-sw", "--get-dnd"])) === "true",
		turnOff: [
			["swaync-client", "-sw", "--dnd-on"],
			["swaync-client", "-sw", "--dnd-off"],
		],
	}),
	"gnome-shell": () => ({
		isQuiet: async () => (await say(["gsettings", "get", ...BANNERS])) === "false",
		turnOff: [
			["gsettings", "set", ...BANNERS, "false"],
			["gsettings", "set", ...BANNERS, "true"],
		],
	}),
	Plasma: () => ({
		isQuiet: async () =>
			/\btrue$/.test(
				await say([
					...NOTIFICATIONS,
					"org.freedesktop.DBus.Properties.Get",
					"string:org.freedesktop.Notifications",
					"string:Inhibited",
				]),
			),
		offWhile: ["kde-inhibit", "--notifications", "sleep", "infinity"],
	}),
};

async function findWay(): Promise<Way | null> {
	if (process.platform !== "linux") return null;
	const about = await say([
		...NOTIFICATIONS,
		"org.freedesktop.Notifications.GetServerInformation",
	]);
	const name = Object.keys(WAYS).find((name) => about.startsWith(name));
	return name ? await WAYS[name]() : null;
}

// Whoever reads from Showrun notices when it ends, also when it is killed.
const PUT_BACK = `trap "" HUP INT TERM; cat > /dev/null; "$@"`;
const END_WITH_US = `"$@" & cat > /dev/null; kill 0`;

/** A small program of its own that turns them on again, however Showrun ends. */
function startKeeper({ turnOff, offWhile }: Way) {
	const command = turnOff?.[1] ?? offWhile ?? [];
	const keeper = spawn(
		"/bin/sh",
		["-c", turnOff ? PUT_BACK : END_WITH_US, "showrun-quiet", ...command],
		{ detached: true, stdio: ["pipe", "ignore", "ignore"] },
	);
	keeper.on("error", () => undefined);
	keeper.stdin.on("error", () => undefined);
	keeper.unref();
	return () => void keeper.stdin.end();
}

/** Whether Showrun knows how to turn notifications off on this computer. */
export const canBeQuiet = () => findWay().then(Boolean, () => false);

/**
 * Turns notifications off. Answers null when Showrun can't on this computer, and
 * otherwise how to have them again. Someone who had them off keeps them off.
 */
export async function beQuiet(): Promise<(() => void) | null> {
	let letGo: (() => void) | undefined;
	try {
		const way = await findWay();
		if (!way) return null;
		if (await way.isQuiet()) return () => undefined;
		// It is there before anything has changed, so nothing can be left behind.
		letGo = startKeeper(way);
		if (way.turnOff) await say(way.turnOff[0]);
		for (let tries = 0; tries < TRIES; tries++) {
			if (await way.isQuiet()) return letGo;
			await new Promise((resolve) => setTimeout(resolve, TRY_AGAIN_AFTER_MS));
		}
	} catch (error) {
		console.warn("Notifications could not be turned off:", error);
	}
	letGo?.();
	return null;
}

/** Follows whether someone wants to have no notifications, however fast that changes. */
export function followQuiet(tell: (notifications: LiveStatus["notifications"]) => void) {
	let isWanted: boolean | null = null;
	let isBusy = false;
	let letGo: (() => void) | null = null;

	async function catchUp() {
		if (isBusy) return;
		isBusy = true;
		for (let done: boolean | null | undefined; done !== isWanted; ) {
			done = isWanted;
			letGo?.();
			letGo = null;
			if (done === null) continue;
			if (done) letGo = await beQuiet();
			const isKnown = letGo !== null || (await canBeQuiet());
			if (done === isWanted) tell(letGo ? "off" : isKnown ? "on" : "unknown");
		}
		isBusy = false;
	}

	/** With null, nobody cares any more, and everything is as it was before. */
	return (wish: boolean | null) => {
		isWanted = wish;
		void catchUp();
	};
}
