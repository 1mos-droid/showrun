import { desktopCapturer, screen } from "electron";
import type { ScreenPoint } from "../ipc/cursor/linuxWaylandPointer";
import { getNativeMacWindowSources } from "../ipc/cursor/bounds";
import { broadcastSelectedSourceChange, getDesktopSources } from "../ipc/register/sources";
import { setSelectedSource } from "../ipc/state";
import { parseWindowId } from "../ipc/utils";
import { desktopKind } from "./desktopKind";
import { type AgentDesktop, ElectronDesktop, type InputDriver } from "./electronDesktop";
import { HyprlandDesktop } from "./hyprlandDesktop";
import { createMacInput } from "./input/macInput";
import { createWindowsInput } from "./input/windowsInput";
import { createX11Input } from "./input/x11Input";

// Picks the desktop control that fits this session. Electron provides the
// displays, cursor and screenshots everywhere but Wayland; the input driver
// is per desktop.

/** Display coordinates to the physical pixels Windows and X11 tools expect. */
function toPhysical(point: ScreenPoint): ScreenPoint {
	if (typeof screen.dipToScreenPoint === "function") return screen.dipToScreenPoint(point);
	const scale = screen.getDisplayNearestPoint(point).scaleFactor || 1;
	return { x: point.x * scale, y: point.y * scale };
}

function toDip(point: ScreenPoint): ScreenPoint {
	if (typeof screen.screenToDipPoint === "function") return screen.screenToDipPoint(point);
	return point;
}

function electronDesktop(name: string, input: InputDriver): AgentDesktop {
	return new ElectronDesktop({
		name,
		displays: screen,
		captureScreens: async (size) =>
			(await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: size })).map(
				(source) => ({
					displayId: source.display_id,
					toPNG: () => source.thumbnail.toPNG(),
					toJPEG: (quality) => source.thumbnail.toJPEG(quality),
				}),
			),
		listWindows: async () =>
			(
				await getDesktopSources({
					types: ["window"],
					thumbnailSize: { width: 0, height: 0 },
				})
			)
				.filter((source) => source.id?.startsWith("window:"))
				.map((source) => ({
					id: source.id as string,
					name: source.windowTitle ?? source.name,
					appName: source.appName,
				})),
		input,
	});
}

export function createAgentDesktop(env: NodeJS.ProcessEnv = process.env): AgentDesktop | null {
	switch (desktopKind(env)) {
		case "hyprland":
			return HyprlandDesktop.detect(env);
		case "windows":
			return electronDesktop("Windows", createWindowsInput({ toNative: toPhysical }));
		case "macos":
			return electronDesktop(
				"macOS",
				createMacInput({
					appForWindow: async (address) => {
						const id = parseWindowId(address);
						const sources = await getNativeMacWindowSources({ maxAgeMs: 1000 });
						const match = sources.find((source) => parseWindowId(source.id) === id);
						return match?.appName ?? null;
					},
				}),
			);
		case "x11":
			return electronDesktop(
				"X11",
				createX11Input({ toNative: toPhysical, fromNative: toDip }),
			);
		default:
			return null;
	}
}

/**
 * Makes a screen or window the next recording's source, as choosing it in
 * the source list would. Hyprland is not handled here: its picker chooses.
 */
export async function selectAgentRecordingSource(
	target: { kind: "screen"; displayId: number } | { kind: "window"; address: string },
): Promise<boolean> {
	const sources = await getDesktopSources(
		{ types: [target.kind], thumbnailSize: { width: 0, height: 0 } },
		{ strict: true },
	);
	const displays = screen.getAllDisplays();
	const source =
		target.kind === "window"
			? sources.find((entry) => entry.id === target.address)
			: (sources.find((entry) => entry.display_id === String(target.displayId)) ??
				// X11 leaves display ids empty; screens come in display order.
				(sources.length === displays.length
					? sources[displays.findIndex((display) => display.id === target.displayId)]
					: undefined));
	if (!source) return false;
	setSelectedSource(source);
	broadcastSelectedSourceChange();
	return true;
}
