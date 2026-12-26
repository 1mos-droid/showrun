import { LIVE_FPS } from "../../src/shared/live";
import { HyprlandDesktop } from "../agent/hyprlandDesktop";
import { getHyprlandSocketPath, queryHyprland } from "../ipc/cursor/linuxWaylandPointer";

// Hyprland stops drawing windows that nobody sees, such as those on another
// workspace. The Live window is made to be there, so it asks for an exception.

/** Every version of Hyprland writes this in another way, and refuses the others. */
const KEEP_DRAWING = [
	(address: string) => `dispatch setprop address:${address} renderunfocused 1`,
	(address: string) => `setprop address:${address} renderunfocused 1`,
	(address: string) => `dispatch setprop address:${address} render_unfocused 1`,
	// With settings in Lua.
	(address: string) =>
		`dispatch hl.dsp.window.set_prop({ prop = "render_unfocused", value = "1", window = "address:${address}" })`,
];
const HOW_OFTEN = [
	`keyword misc:render_unfocused_fps ${LIVE_FPS}`,
	`eval hl.config({ misc = { render_unfocused_fps = ${LIVE_FPS} } })`,
];

/** Finds one of Showrun's own windows. */
export async function findOwnWindow(title: string): Promise<string | null> {
	const windows = (await HyprlandDesktop.detect()?.windows()) ?? [];
	return windows.find((window) => window.own && window.title === title)?.address ?? null;
}

/** Keeps a window drawn while it is out of sight. Gives what Hyprland took, or why it didn't. */
export async function keepDrawn(title: string): Promise<{ command: string } | { refusal: string }> {
	const socket = getHyprlandSocketPath();
	// It takes a moment until Hyprland knows a window that was just shown.
	let address = await findOwnWindow(title);
	for (let tries = 0; !address && tries < 20; tries++) {
		await new Promise((resolve) => setTimeout(resolve, 100));
		address = await findOwnWindow(title);
	}
	if (!socket || !address) return { refusal: "The window wasn't found." };
	let refusal = "";
	for (const command of KEEP_DRAWING.map((write) => write(address))) {
		const answer = (await queryHyprland(socket, command))?.trim();
		if (answer === "ok") {
			for (const wish of HOW_OFTEN)
				if ((await queryHyprland(socket, wish))?.trim() === "ok") break;
			return { command };
		}
		refusal = `${command}: ${answer ?? "no answer"}`;
	}
	return { refusal };
}
