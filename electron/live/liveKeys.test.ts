import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveKey } from "../../src/shared/live";

const desk = vi.hoisted(() => ({
	registered: new Map<string, () => void>(),
	taken: new Set<string>(),
	hyprland: null as string | null,
	bound: null as { press(name: string): void; released: boolean } | null,
}));
vi.mock("electron", () => ({
	globalShortcut: {
		register(accelerator: string, onPress: () => void) {
			if (desk.taken.has(accelerator)) return false;
			desk.registered.set(accelerator, onPress);
			return true;
		},
		unregister: (accelerator: string) => desk.registered.delete(accelerator),
	},
}));
vi.mock("../ipc/cursor/linuxWaylandPointer", () => ({
	getHyprlandSocketPath: () => desk.hyprland,
}));
vi.mock("./hyprlandKeys", () => ({
	async bindHyprlandKeys(_: string, __: unknown, onKey: (name: string) => void) {
		const bound = { press: onKey, released: false };
		desk.bound = bound;
		return {
			missing: ["hold"],
			async release() {
				bound.released = true;
			},
		};
	},
}));

const { listenToLiveKeys } = await import("./liveKeys");

describe("the keys of live mode", () => {
	const pressed: LiveKey[] = [];
	const labels = vi.fn();
	let stop: () => void;
	const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
	const start = (name: string) => {
		Object.defineProperty(process, "platform", { ...platform, value: name });
		stop = listenToLiveKeys((key) => pressed.push(key), labels);
	};
	const press = (letter: string) => desk.registered.get(`CommandOrControl+Alt+${letter}`)?.();

	beforeEach(() => {
		vi.useFakeTimers({ now: 5000 });
		pressed.length = 0;
		labels.mockClear();
		desk.registered.clear();
		desk.taken.clear();
		Object.assign(desk, { hyprland: null, bound: null });
	});
	afterEach(() => {
		stop();
		vi.useRealTimers();
		Object.defineProperty(process, "platform", platform);
	});

	it("are the same everywhere, and gone afterwards", () => {
		start("win32");
		expect(labels).toHaveBeenCalledWith({ zoom: "Ctrl+Alt+Z", hold: "Ctrl+Alt+P" });
		press("Z");
		press("P");
		expect(pressed).toEqual(["zoom", "hold"]);
		stop();
		expect(desk.registered.size).toBe(0);
	});

	it("are called what a Mac calls them", () => {
		start("darwin");
		expect(labels).toHaveBeenCalledWith({ zoom: "⌥⌘Z", hold: "⌥⌘P" });
	});

	it("leave out one that belongs to something else", () => {
		desk.taken.add("CommandOrControl+Alt+P");
		start("linux");
		expect(labels).toHaveBeenCalledWith({ zoom: "Ctrl+Alt+Z" });
	});

	it("count once while they stay down", () => {
		start("linux");
		for (const waitMs of [0, 600, 40, 40, 40]) {
			vi.advanceTimersByTime(waitMs);
			press("Z");
		}
		expect(pressed).toEqual(["zoom"]);
		vi.advanceTimersByTime(800);
		press("Z");
		expect(pressed).toEqual(["zoom", "zoom"]);
	});

	it("come from Hyprland itself where that runs", async () => {
		desk.hyprland = "/run/hypr/.socket.sock";
		start("linux");
		expect(desk.registered.size).toBe(0);
		await vi.waitFor(() => expect(labels).toHaveBeenCalledWith({ zoom: "Ctrl+Alt+Z" }));
		desk.bound?.press("zoom");
		expect(pressed).toEqual(["zoom"]);
		stop();
		desk.bound?.press("zoom");
		await vi.waitFor(() => expect(desk.bound?.released).toBe(true));
		expect(pressed).toEqual(["zoom"]);
	});
});
