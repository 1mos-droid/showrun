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
	/** Asks whether it is quiet, and what the answer looks like then. */
	ask: Command;
	isQuiet: RegExp;
	off?: Command;
	on?: Command;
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
async function findMakoWay(): Promise<Way | null> {
	const settings = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
	const text = await fs.readFile(path.join(settings, "mako", "config"), "utf8");
	const mode = text
		.split(/^\s*(?=\[)/m)
		.filter((part) => /^\s*invisible\s*=\s*(1|true)\s*$/m.test(part))
		.map((part) => /^\[mode="?([\w-]+)"?\]\s*$/m.exec(part)?.[1])
		.find(Boolean);
	if (!mode) return null;
	return {
		ask: ["makoctl", "mode"],
		isQuiet: new RegExp(`^${mode}$`, "m"),
		off: ["makoctl", "mode", "-a", mode],
		on: ["makoctl", "mode", "-r", mode],
	};
}

/** By the name that the program calls itself. */
const WAYS: Record<string, Way> = {
	dunst: {
		ask: ["dunstctl", "is-paused"],
		isQuiet: /^true$/,
		off: ["dunstctl", "set-paused", "true"],
		on: ["dunstctl", "set-paused", "false"],
	},
	SwayNotificationCenter: {
		ask: ["swaync-client", "-sw", "--get-dnd"],
		isQuiet: /^true$/,
		off: ["swaync-client", "-sw", "--dnd-on"],
		on: ["swaync-client", "-sw", "--dnd-off"],
	},
	"gnome-shell": {
		ask: ["gsettings", "get", ...BANNERS],
		isQuiet: /^false$/,
		off: ["gsettings", "set", ...BANNERS, "false"],
		on: ["gsettings", "set", ...BANNERS, "true"],
	},
	Plasma: {
		ask: [
			...NOTIFICATIONS,
			"org.freedesktop.DBus.Properties.Get",
			"string:org.freedesktop.Notifications",
			"string:Inhibited",
		],
		isQuiet: /\btrue$/,
		offWhile: ["kde-inhibit", "--notifications", "sleep", "infinity"],
	},
};

async function findWay(): Promise<Way | null> {
	if (process.platform !== "linux") return null;
	const about = await say([
		...NOTIFICATIONS,
		"org.freedesktop.Notifications.GetServerInformation",
	]);
	if (about.startsWith("mako")) return findMakoWay();
	const name = Object.keys(WAYS).find((name) => about.startsWith(name));
	return name ? WAYS[name] : null;
}

// Whoever reads from Showrun notices when it ends, also when it is killed.
const PUT_BACK = `trap "" HUP INT TERM; cat > /dev/null; "$@"`;
const END_WITH_US = `"$@" & cat > /dev/null; kill 0`;

/** A small program of its own that turns them on again, however Showrun ends. */
function startKeeper({ on, offWhile }: Way) {
	const command = on ?? offWhile ?? [];
	const keeper = spawn(
		"/bin/sh",
		["-c", on ? PUT_BACK : END_WITH_US, "showrun-quiet", ...command],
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
		const isQuiet = async () => way.isQuiet.test(await say(way.ask));
		if (await isQuiet()) return () => undefined;
		// It is there before anything has changed, so nothing can be left behind.
		letGo = startKeeper(way);
		if (way.off) await say(way.off);
		for (let tries = 0; tries < TRIES; tries++) {
			if (await isQuiet()) return letGo;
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
