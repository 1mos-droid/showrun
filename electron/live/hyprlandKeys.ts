import net from "node:net";
import path from "node:path";
import { queryHyprland } from "../ipc/cursor/linuxWaylandPointer";

// An app can't take a key on Hyprland, and its portal doesn't tell which key an
// app would like. But Hyprland takes new keys while it runs, and can announce
// them to everyone who listens. Both end with live mode.

const OURS = "showrun-live-";
/** The numbers of Ctrl and Alt in Hyprland's list of keys. */
const CTRL_ALT = 4 + 8;

type Key = { name: string; letter: string };
type Bind = { modmask?: number; key?: string; arg?: string };

/** Settings can be in Hyprland's own language or in Lua, which refuses the other's commands. */
const BIND = [
	({ name, letter }: Key) => `keyword bind CTRL ALT,${letter},event,${OURS}${name}`,
	({ name, letter }: Key) =>
		`eval hl.bind("CTRL + ALT + ${letter}", hl.dsp.event("${OURS}${name}"))`,
];
const UNBIND = [
	({ letter }: Key) => `keyword unbind CTRL ALT,${letter}`,
	({ letter }: Key) => `eval hl.unbind("CTRL + ALT + ${letter}")`,
];

/** Tells of these keys, with Ctrl and Alt, until they are released. A key that already does something stays as it is. */
export async function bindHyprlandKeys(
	socketPath: string,
	keys: readonly Key[],
	onKey: (name: string) => void,
) {
	const tell = async (ways: ((key: Key) => string)[], key: Key) => {
		for (const write of ways)
			if ((await queryHyprland(socketPath, write(key)))?.trim() === "ok") return true;
		return false;
	};
	/** What a key does now: nothing, what Showrun asked for, or something else. */
	const meanings = async () => {
		let binds: Bind[];
		try {
			binds = JSON.parse((await queryHyprland(socketPath, "j/binds")) ?? "");
		} catch {
			return () => "unknown";
		}
		return ({ name, letter }: Key) => {
			const same = binds.filter(
				(bind) =>
					bind.modmask === CTRL_ALT && bind.key?.toLowerCase() === letter.toLowerCase(),
			);
			if (same.length === 0) return "nothing";
			return same.every(({ arg }) => arg === `${OURS}${name}`) ? "ours" : "other";
		};
	};
	const bindAll = async () => {
		const missing: string[] = [];
		const meaningOf = await meanings();
		for (const key of keys) {
			const meaning = meaningOf(key);
			if (meaning === "ours" || (meaning === "nothing" && (await tell(BIND, key)))) continue;
			missing.push(key.name);
		}
		return missing;
	};

	let rest = "";
	const events = net.createConnection(path.join(path.dirname(socketPath), ".socket2.sock"));
	events.on("error", () => undefined);
	events.on("data", (chunk) => {
		const lines = (rest + chunk.toString("utf8")).split("\n");
		rest = lines.pop() ?? "";
		for (const line of lines) {
			const [event, data] = line.split(">>");
			// Hyprland reads its settings again whenever they change, and forgets the rest.
			if (event === "configreloaded") void bindAll();
			const key = keys.find(({ name }) => data === `${OURS}${name}`);
			if (key) onKey(key.name);
		}
	});

	return {
		missing: await bindAll(),
		async release() {
			events.destroy();
			const meaningOf = await meanings();
			for (const key of keys) if (meaningOf(key) === "ours") await tell(UNBIND, key);
		},
	};
}
