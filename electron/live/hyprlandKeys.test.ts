import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindHyprlandKeys } from "./hyprlandKeys";

type Bind = { modmask: number; key: string; dispatcher: string; arg: string };

/** As much of Hyprland as keys need, with settings in one of its two languages. */
class StandIn {
	readonly folder = mkdtempSync(path.join(tmpdir(), "keys-"));
	readonly socket = path.join(this.folder, ".socket.sock");
	binds: Bind[] = [];
	private readonly listeners = new Set<net.Socket>();
	private readonly servers: net.Server[] = [];

	constructor(private readonly isLua: boolean) {}

	async start() {
		const listen = (name: string, onSocket: (socket: net.Socket) => void) =>
			new Promise<void>((resolve) => {
				const server = net.createServer(onSocket);
				this.servers.push(server);
				server.listen(path.join(this.folder, name), resolve);
			});
		await listen(".socket.sock", (socket) =>
			socket.once("data", (command) => socket.end(this.answer(command.toString()))),
		);
		await listen(".socket2.sock", (socket) => {
			this.listeners.add(socket);
			socket.on("close", () => this.listeners.delete(socket));
			socket.on("error", () => undefined);
		});
	}

	say(text: string) {
		for (const listener of this.listeners) listener.write(text);
	}

	press(letter: string) {
		for (const { key, dispatcher, arg } of this.binds)
			if (key === letter && dispatcher === "event") this.say(`custom>>${arg}\n`);
	}

	get isHeard() {
		return this.listeners.size > 0;
	}

	stop() {
		for (const listener of this.listeners) listener.destroy();
		for (const server of this.servers) server.close();
		rmSync(this.folder, { recursive: true });
	}

	private answer(command: string) {
		if (command === "j/binds") return JSON.stringify(this.binds);
		const [bind, unbind] = this.isLua
			? [
					/^eval hl\.bind\("CTRL \+ ALT \+ (\w)", hl\.dsp\.event\("([\w-]+)"\)\)$/,
					/^eval hl\.unbind\("CTRL \+ ALT \+ (\w)"\)$/,
				]
			: [/^keyword bind CTRL ALT,(\w),event,([\w-]+)$/, /^keyword unbind CTRL ALT,(\w)$/];
		const added = bind.exec(command);
		if (added)
			this.binds.push({ modmask: 12, key: added[1], dispatcher: "event", arg: added[2] });
		const removed = unbind.exec(command);
		if (removed) this.binds = this.binds.filter(({ key }) => key !== removed[1]);
		return added || removed ? "ok" : "unknown request";
	}
}

const KEYS = [
	{ name: "zoom", letter: "Z" },
	{ name: "hold", letter: "P" },
];
const other: Bind = { modmask: 12, key: "p", dispatcher: "exec", arg: "firefox" };

describe.each([
	["its own language", false],
	["Lua", true],
])("keys on a Hyprland with settings in %s", (_, isLua) => {
	let desktop: StandIn;
	const pressed: string[] = [];
	beforeEach(async () => {
		pressed.length = 0;
		desktop = new StandIn(isLua);
		await desktop.start();
	});
	afterEach(() => desktop.stop());

	const bind = async () => {
		const bound = await bindHyprlandKeys(desktop.socket, KEYS, (name) => pressed.push(name));
		await vi.waitFor(() => expect(desktop.isHeard).toBe(true));
		return bound;
	};

	it("tells of them, and leaves none behind", async () => {
		const { missing, release } = await bind();
		expect(missing).toEqual([]);
		desktop.press("Z");
		desktop.press("P");
		// News can come in pieces.
		desktop.say("workspace>>2\ncustom>>showrun-");
		await new Promise((resolve) => setTimeout(resolve, 20));
		desktop.say("live-zoom\n");
		await vi.waitFor(() => expect(pressed).toEqual(["zoom", "hold", "zoom"]));
		await release();
		expect(desktop.binds).toEqual([]);
	});

	it("leaves a key alone that does something else", async () => {
		desktop.binds = [other];
		const { missing, release } = await bind();
		expect(missing).toEqual(["hold"]);
		expect(desktop.binds).toHaveLength(2);
		await release();
		expect(desktop.binds).toEqual([other]);
	});

	it("doesn't ask twice for a key that an earlier time left behind", async () => {
		await bind();
		const { missing, release } = await bind();
		expect(missing).toEqual([]);
		expect(desktop.binds).toHaveLength(2);
		await release();
		expect(desktop.binds).toEqual([]);
	});

	it("asks again when the settings were read again, and respects what is new in them", async () => {
		const { release } = await bind();
		desktop.binds = [other];
		desktop.say("configreloaded>>\n");
		await vi.waitFor(() => expect(desktop.binds).toHaveLength(2));
		await release();
		expect(desktop.binds).toEqual([other]);
	});
});

it("goes on without keys when Hyprland doesn't answer", async () => {
	const { missing, release } = await bindHyprlandKeys("/nowhere/.socket.sock", KEYS, () => {});
	expect(missing).toEqual(["zoom", "hold"]);
	await release();
});
