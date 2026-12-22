import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it, vi } from "vitest";
import {
	buildHudMenuTemplate,
	HUD_SHOW_MENU_CHANNEL,
	registerHudNativeMenuIpc,
} from "./hudNativeMenu";

const anchor = { left: 200, top: 104, right: 236, bottom: 140 };
const items = [
	{ kind: "heading", label: "Countdown" },
	{ kind: "check", id: "delay:0", label: "No delay", checked: true },
	{ kind: "check", id: "delay:3", label: "3 sec", checked: false },
	{ kind: "separator" },
	{ kind: "action", id: "settings", label: "Sound & video" },
];

function setup() {
	const webContents = {};
	const win = { webContents, isDestroyed: () => false };
	let handler: (event: { sender: object }, raw: unknown) => Promise<unknown>;
	const popups: Array<{
		template: MenuItemConstructorOptions[];
		options: { x: number; y: number; window: unknown; callback: () => void };
		closePopup: ReturnType<typeof vi.fn>;
	}> = [];
	let time = 0;
	const timers: Array<() => void> = [];
	registerHudNativeMenuIpc({
		ipcMain: {
			handle: (channel: string, listener: typeof handler) => {
				expect(channel).toBe(HUD_SHOW_MENU_CHANNEL);
				handler = listener;
			},
		} as never,
		Menu: {
			buildFromTemplate: (template) => {
				const entry = { template, options: undefined as never, closePopup: vi.fn() };
				popups.push(entry);
				return {
					popup: (options: never) => {
						entry.options = options;
					},
					closePopup: entry.closePopup,
				} as never;
			},
		},
		getHudWindow: () => win as never,
		now: () => time,
		setTimer: (callback) => {
			timers.push(callback);
		},
	});
	return {
		win,
		popups,
		show: (raw: unknown, sender: object = webContents) => handler({ sender }, raw),
		advance: (ms: number) => {
			time += ms;
		},
		flushTimers: () => {
			for (const timer of timers.splice(0)) timer();
		},
	};
}

describe("buildHudMenuTemplate", () => {
	it("maps items to checkbox, action, separator and disabled heading entries", () => {
		const onPick = vi.fn();
		const template = buildHudMenuTemplate(
			[
				{ kind: "heading", label: "Countdown" },
				{ kind: "check", id: "delay:3", label: "3 sec", checked: true },
				{ kind: "separator" },
				{ kind: "action", id: "off", label: "Off", enabled: false },
			],
			onPick,
			"darwin",
		);
		expect(template.map(({ click: _click, ...entry }) => entry)).toEqual([
			{ label: "Countdown", enabled: false },
			{ type: "checkbox", label: "3 sec", checked: true, enabled: true },
			{ type: "separator" },
			{ label: "Off", enabled: false },
		]);
		template[1].click?.({} as never, undefined, {} as never);
		expect(onPick).toHaveBeenCalledWith("delay:3");
	});

	it("never uses radio items, which would check a device while it is off", () => {
		const template = buildHudMenuTemplate(
			[
				{ kind: "check", id: "a", label: "A", checked: false },
				{ kind: "check", id: "b", label: "B", checked: false },
			],
			vi.fn(),
		);
		expect(template.some((entry) => entry.type === "radio")).toBe(false);
	});

	it("keeps ampersands visible on Windows and Linux", () => {
		const item = [{ kind: "action" as const, id: "a", label: "Mic & Cam" }];
		expect(buildHudMenuTemplate(item, vi.fn(), "linux")[0].label).toBe("Mic && Cam");
		expect(buildHudMenuTemplate(item, vi.fn(), "win32")[0].label).toBe("Mic && Cam");
		expect(buildHudMenuTemplate(item, vi.fn(), "darwin")[0].label).toBe("Mic & Cam");
	});
});

describe("registerHudNativeMenuIpc", () => {
	it("opens the menu above the trigger and resolves with the picked item", async () => {
		const { popups, show, win, advance } = setup();
		const result = show({ anchor, items });
		expect(popups).toHaveLength(1);
		expect(popups[0].options).toMatchObject({ window: win, x: 200, y: 98 });
		advance(800);
		popups[0].template[2].click?.({} as never, undefined, {} as never);
		await expect(result).resolves.toEqual({ status: "picked", id: "delay:3" });
	});

	it("reports a menu the user closed as dismissed", async () => {
		const { popups, show, advance, flushTimers } = setup();
		const result = show({ anchor, items });
		advance(900);
		popups[0].options.callback();
		flushTimers();
		await expect(result).resolves.toEqual({ status: "dismissed" });
	});

	it("still reports a pick whose click runs after the close callback", async () => {
		const { popups, show, advance, flushTimers } = setup();
		const result = show({ anchor, items });
		advance(900);
		popups[0].options.callback();
		popups[0].template[1].click?.({} as never, undefined, {} as never);
		flushTimers();
		await expect(result).resolves.toEqual({ status: "picked", id: "delay:0" });
	});

	it("reports a menu the OS closed at once as unavailable, so the bar can fall back", async () => {
		const { popups, show, advance, flushTimers } = setup();
		const result = show({ anchor, items });
		advance(20);
		popups[0].options.callback();
		flushTimers();
		await expect(result).resolves.toEqual({ status: "unavailable" });
	});

	it("closes the previous menu when another one opens", async () => {
		const { popups, show } = setup();
		const first = show({ anchor, items });
		const second = show({ anchor, items });
		expect(popups[0].closePopup).toHaveBeenCalled();
		await expect(first).resolves.toEqual({ status: "dismissed" });
		popups[1].template[1].click?.({} as never, undefined, {} as never);
		await expect(second).resolves.toEqual({ status: "picked", id: "delay:0" });
	});

	it("ignores other windows and malformed requests", async () => {
		const { popups, show } = setup();
		await expect(show({ anchor, items }, {})).resolves.toEqual({ status: "unavailable" });
		await expect(show({ anchor, items: "nope" })).resolves.toEqual({ status: "dismissed" });
		expect(popups).toHaveLength(0);
	});
});
