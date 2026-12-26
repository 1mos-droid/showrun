import { globalShortcut } from "electron";
import type { LiveKey } from "../../src/shared/live";
import { getHyprlandSocketPath } from "../ipc/cursor/linuxWaylandPointer";
import { bindHyprlandKeys } from "./hyprlandKeys";

// While someone works in the window that is shown, the bar is out of reach. The
// keys work everywhere, but only as long as live mode is on.

/** The zoom has the same key as in a recording. */
const LETTERS: Record<LiveKey, string> = { zoom: "Z", hold: "P" };
const NAMES = Object.keys(LETTERS) as LiveKey[];
/** A key that stays down comes again and again, first after this long at most. */
const REPEATS_AFTER_MS = 700;

const labelOf = (letter: string) =>
	process.platform === "darwin" ? `⌥⌘${letter}` : `Ctrl+Alt+${letter}`;

/**
 * Listens to the keys, and tells once which of them work and what they are
 * called. The others belong to something else on this computer.
 */
export function listenToLiveKeys(
	onKey: (key: LiveKey) => void,
	onReady: (labels: Partial<Record<LiveKey, string>>) => void,
): () => void {
	let isOver = false;
	const heardAtMs: Partial<Record<LiveKey, number>> = {};
	const hear = (key: LiveKey) => {
		const last = heardAtMs[key] ?? Number.NEGATIVE_INFINITY;
		heardAtMs[key] = Date.now();
		if (!isOver && Date.now() - last >= REPEATS_AFTER_MS) onKey(key);
	};
	const ready = (missing: readonly string[]) =>
		onReady(
			Object.fromEntries(
				NAMES.filter((key) => !missing.includes(key)).map((key) => [
					key,
					labelOf(LETTERS[key]),
				]),
			),
		);

	const socketPath = process.platform === "linux" ? getHyprlandSocketPath() : null;
	if (socketPath) {
		const binding = bindHyprlandKeys(
			socketPath,
			NAMES.map((name) => ({ name, letter: LETTERS[name] })),
			(name) => hear(name as LiveKey),
		);
		void binding.then(({ missing }) => isOver || ready(missing));
		return () => {
			isOver = true;
			void binding.then(({ release }) => release());
		};
	}

	const accelerators = NAMES.map((key) => `CommandOrControl+Alt+${LETTERS[key]}`);
	ready(NAMES.filter((key, index) => !take(accelerators[index], () => hear(key))));
	return () => {
		isOver = true;
		for (const accelerator of accelerators) globalShortcut.unregister(accelerator);
	};
}

function take(accelerator: string, onPress: () => void) {
	try {
		return globalShortcut.register(accelerator, onPress);
	} catch {
		return false;
	}
}
