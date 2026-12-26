import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { beQuiet, followQuiet } from "./quiet";

// Every program that shows notifications is a small script here, which keeps
// what it was told in a file. Showrun's own part runs as it is.

const STATE = '"$DESK/state"';
const PROGRAMS: Record<string, Record<string, string>> = {
	dunst: {
		dunstctl: `case "$1" in is-paused) cat ${STATE};; set-paused) printf %s "$2" > ${STATE};; esac`,
	},
	mako: {
		makoctl: `case "$2" in
			-a) printf %s true > ${STATE}; printf %s "$3" > "$DESK/mode";;
			-r) [ "$3" = "$(cat "$DESK/mode")" ] && printf %s false > ${STATE};;
			*) echo default; [ "$(cat ${STATE})" = true ] && cat "$DESK/mode";;
		esac; true`,
	},
	SwayNotificationCenter: {
		"swaync-client": `[ "$1" = -sw ] || exit 1
		case "$2" in --get-dnd) ;; --dnd-on) printf %s true > ${STATE};; --dnd-off) printf %s false > ${STATE};; esac
		cat ${STATE}`,
	},
	"gnome-shell": {
		gsettings: `[ "$3" = show-banners ] || exit 1
		case "$1" in
			get) [ "$(cat ${STATE})" = true ] && echo false || echo true;;
			set) [ "$4" = false ] && printf %s true > ${STATE} || printf %s false > ${STATE};;
		esac`,
	},
	Plasma: {
		"kde-inhibit": `[ "$1" = --notifications ] || exit 1; shift
		trap 'printf %s false > ${STATE}; exit' TERM
		sleep 0.2; printf %s true > ${STATE}; "$@" & wait`,
	},
};

describe.runIf(process.platform === "linux")("being quiet", () => {
	const { PATH, XDG_CONFIG_HOME, DESK } = process.env;
	let desk: string;
	let started: ChildProcess[] = [];

	const state = () => fs.readFile(path.join(desk, "state"), "utf8");
	const write = async (name: string, script: string) =>
		fs.writeFile(path.join(desk, "bin", name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });

	async function useDesk(name: string, isQuiet = false) {
		await fs.writeFile(path.join(desk, "state"), String(isQuiet));
		await write(
			"dbus-send",
			`case "$*" in
				*GetServerInformation) echo "   ${name}   someone   1.0   1.2";;
				*Inhibited) echo "   variant       boolean $(cat ${STATE})";;
			esac`,
		);
		for (const [program, script] of Object.entries(PROGRAMS[name] ?? {}))
			await write(program, script);
	}

	beforeEach(async () => {
		desk = await fs.mkdtemp(path.join(os.tmpdir(), "showrun-quiet-"));
		await fs.mkdir(path.join(desk, "bin"));
		await fs.mkdir(path.join(desk, "mako"));
		await fs.writeFile(path.join(desk, "mode"), "dnd");
		await fs.writeFile(
			path.join(desk, "mako", "config"),
			"width=300\n[urgency=low]\ninvisible=1\n[mode=away]\ndefault-timeout=0\n[mode=dnd]\ninvisible=1\n",
		);
		Object.assign(process.env, {
			PATH: `${path.join(desk, "bin")}:${PATH}`,
			XDG_CONFIG_HOME: desk,
			DESK: desk,
		});
		started = [];
	});
	afterEach(async () => {
		for (const each of started) each.kill("SIGKILL");
		Object.assign(process.env, { PATH, XDG_CONFIG_HOME, DESK });
		if (XDG_CONFIG_HOME === undefined) delete process.env.XDG_CONFIG_HOME;
		if (DESK === undefined) delete process.env.DESK;
		await fs.rm(desk, { recursive: true, force: true });
	});

	for (const name of Object.keys(PROGRAMS)) {
		it(`is quiet with ${name}, and only for as long as wanted`, async () => {
			await useDesk(name);
			const letGo = await beQuiet();
			expect(letGo).not.toBeNull();
			expect(await state()).toBe("true");
			letGo?.();
			await expect.poll(state).toBe("false");
		});

		it(`leaves ${name} alone when it is quiet already`, async () => {
			await useDesk(name, true);
			const letGo = await beQuiet();
			expect(letGo).not.toBeNull();
			letGo?.();
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(await state()).toBe("true");
		});

		it(`has ${name} back to normal when Showrun is killed`, async () => {
			await useDesk(name);
			const script = path.join(desk, "showrun.ts");
			await fs.writeFile(
				script,
				`import { beQuiet } from ${JSON.stringify(path.resolve(__dirname, "quiet.ts"))};
				await beQuiet();
				console.log("quiet");
				setInterval(() => undefined, 1000);`,
			);
			const showrun = spawn(process.execPath, ["--experimental-strip-types", script], {
				env: process.env,
				stdio: ["ignore", "pipe", "ignore"],
			});
			started.push(showrun);
			await new Promise((resolve) => showrun.stdout?.once("data", resolve));
			expect(await state()).toBe("true");
			showrun.kill("SIGKILL");
			await expect.poll(state).toBe("false");
		});
	}

	it("follows someone who changes their mind", async () => {
		await useDesk("dunst");
		const told: string[] = [];
		const want = followQuiet((notifications) => told.push(notifications));
		want(true);
		want(false);
		want(true);
		await expect.poll(() => told.length).toBeGreaterThan(0);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(told.at(-1)).toBe("off");
		expect(await state()).toBe("true");
		want(false);
		await expect.poll(state).toBe("false");
		await expect.poll(() => told.at(-1)).toBe("on");
		want(true);
		want(null);
		await new Promise((resolve) => setTimeout(resolve, 500));
		expect(await state()).toBe("false");
	});

	it("says when it can't be quiet", async () => {
		await useDesk("something else");
		expect(await beQuiet()).toBeNull();
		// Without a mode for it, mako shows everything.
		await useDesk("mako");
		await fs.writeFile(path.join(desk, "mako", "config"), "[mode=away]\ndefault-timeout=0\n");
		expect(await beQuiet()).toBeNull();
		expect(await state()).toBe("false");
	});

	it("doesn't say it is quiet when nothing has changed", async () => {
		await useDesk("dunst");
		await write("dunstctl", "echo false");
		expect(await beQuiet()).toBeNull();
	});
});
