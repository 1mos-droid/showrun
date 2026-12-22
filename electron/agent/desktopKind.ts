import { isLikelyLinuxWaylandSession } from "../ipc/register/sourceMapping";

/** Which desktop control fits this session. "wayland" is GNOME, KDE and others, through the portal. */
export type DesktopKind = "hyprland" | "windows" | "macos" | "x11" | "wayland" | "other";

export function desktopKind(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
): DesktopKind {
	if (platform === "win32") return "windows";
	if (platform === "darwin") return "macos";
	if (platform !== "linux") return "other";
	if (env.HYPRLAND_INSTANCE_SIGNATURE?.trim()) return "hyprland";
	return isLikelyLinuxWaylandSession(env) ? "wayland" : "x11";
}

/** Programs each desktop needs. Tesseract only reads text, so it is optional everywhere. */
export const DESKTOP_PROGRAMS: Record<DesktopKind, string[]> = {
	hyprland: ["grim", "ydotool", "wtype", "tesseract"],
	x11: ["xdotool", "tesseract"],
	windows: ["tesseract"],
	macos: ["tesseract"],
	wayland: ["tesseract"],
	other: [],
};
