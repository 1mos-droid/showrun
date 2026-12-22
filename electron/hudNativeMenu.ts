import type {
	BrowserWindow,
	Menu as ElectronMenu,
	IpcMain,
	IpcMainInvokeEvent,
	MenuItemConstructorOptions,
} from "electron";
import {
	getHudMenuPopupPoint,
	type HudMenuItem,
	type HudMenuResult,
	isInstantHudMenuClose,
	sanitizeHudMenuRequest,
} from "../src/lib/hudMenu";

export const HUD_SHOW_MENU_CHANNEL = "hud-overlay-show-menu";

/**
 * Turns the renderer's menu description into an Electron menu template.
 * Choices use checkboxes, not radio items: Electron checks the first radio item
 * of a group when none is checked, which would show a device as selected while
 * the microphone or camera is off.
 */
export function buildHudMenuTemplate(
	items: HudMenuItem[],
	onPick: (id: string) => void,
	platform: NodeJS.Platform = process.platform,
): MenuItemConstructorOptions[] {
	// Windows and Linux read "&" as a keyboard-mnemonic marker; double it so a
	// device named "Mic & Camera" keeps its ampersand.
	const text = (label: string) => (platform === "darwin" ? label : label.replace(/&/g, "&&"));
	return items.map((item): MenuItemConstructorOptions => {
		switch (item.kind) {
			case "separator":
				return { type: "separator" };
			case "heading":
				return { label: text(item.label), enabled: false };
			case "action":
				return {
					label: text(item.label),
					enabled: item.enabled !== false,
					click: () => onPick(item.id),
				};
			case "check":
				return {
					type: "checkbox",
					label: text(item.label),
					checked: item.checked,
					enabled: item.enabled !== false,
					click: () => onPick(item.id),
				};
		}
	});
}

interface HudMenuFactory {
	buildFromTemplate(
		template: MenuItemConstructorOptions[],
	): Pick<ElectronMenu, "popup" | "closePopup">;
}

/**
 * Lets only the recording bar's own renderer open native menus over the bar.
 * Each call resolves once: with the picked item, with "dismissed" when the user
 * closes the menu, or with "unavailable" when the OS closes it at once (the
 * renderer then falls back to its in-app menu).
 */
export function registerHudNativeMenuIpc({
	ipcMain,
	Menu,
	getHudWindow,
	now = Date.now,
	setTimer = setTimeout,
}: {
	ipcMain: Pick<IpcMain, "handle">;
	Menu: HudMenuFactory;
	getHudWindow: () => BrowserWindow | null;
	now?: () => number;
	setTimer?: (callback: () => void, ms: number) => unknown;
}) {
	let closeActiveMenu: (() => void) | null = null;

	ipcMain.handle(
		HUD_SHOW_MENU_CHANNEL,
		(event: IpcMainInvokeEvent, raw: unknown): Promise<HudMenuResult> => {
			const win = getHudWindow();
			if (!win || win.isDestroyed() || event.sender !== win.webContents) {
				return Promise.resolve({ status: "unavailable" });
			}
			const request = sanitizeHudMenuRequest(raw);
			if (!request) {
				return Promise.resolve({ status: "dismissed" });
			}

			// One menu at a time: a second trigger replaces the open menu.
			closeActiveMenu?.();

			return new Promise<HudMenuResult>((resolve) => {
				let settled = false;
				const settle = (result: HudMenuResult) => {
					if (settled) return;
					settled = true;
					if (closeActiveMenu === close) closeActiveMenu = null;
					resolve(result);
				};
				const menu = Menu.buildFromTemplate(
					buildHudMenuTemplate(request.items, (id) => settle({ status: "picked", id })),
				);
				const close = () => {
					// Replaced on purpose, so this is not an OS refusal.
					settle({ status: "dismissed" });
					if (!win.isDestroyed()) menu.closePopup(win);
				};
				closeActiveMenu = close;
				const openedAt = now();
				const { x, y } = getHudMenuPopupPoint(request.anchor);
				try {
					menu.popup({
						window: win,
						x,
						y,
						callback: () => {
							const closedAt = now();
							// Some platforms run an item's click after the close callback.
							setTimer(() => {
								settle(
									isInstantHudMenuClose(openedAt, closedAt)
										? { status: "unavailable" }
										: { status: "dismissed" },
								);
							}, 50);
						},
					});
				} catch (error) {
					console.warn("Failed to show the recording bar menu:", error);
					settle({ status: "unavailable" });
				}
			});
		},
	);
}
