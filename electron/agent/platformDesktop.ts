import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { desktopCapturer, nativeImage, screen } from "electron";
import type { ScreenPart } from "../../src/shared/shootAgain";
import { resolveLinuxWindowBounds, resolveMacWindowBounds } from "../ipc/cursor/bounds";
import type { ScreenPoint } from "../ipc/cursor/linuxWaylandPointer";
import { toDesktopPoints } from "../ipc/cursor/telemetry";
import { ensureMacInputBinary, getLinuxPortalCaptureBinaryPath } from "../ipc/paths/binaries";
import { broadcastSelectedSourceChange, getDesktopSources } from "../ipc/register/sources";
import { createAreaSource, supportsAreaCapture, validateAreaOnDisplay } from "../ipc/sourceArea";
import { setSelectedSource } from "../ipc/state";
import { resizeCaptureWindow } from "../ipc/windowResize";
import { resolveWindowsWindowBounds } from "../ipc/windowsWindowControl";
import { desktopKind } from "./desktopKind";
import { type AgentDesktop, ElectronDesktop, type InputDriver } from "./electronDesktop";
import { HyprlandDesktop } from "./hyprlandDesktop";
import { startLineHelper } from "./input/lineHelper";
import { createMacInput } from "./input/macInput";
import { createWindowsInput } from "./input/windowsInput";
import { createX11Input } from "./input/x11Input";
import { PortalDesktop, type PortalImage, startPortalHelper } from "./portalDesktop";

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
		windowBounds: async (id) => {
			const resolve = {
				darwin: resolveMacWindowBounds,
				win32: resolveWindowsWindowBounds,
				linux: resolveLinuxWindowBounds,
			}[process.platform as string];
			const bounds = await resolve?.({ id, name: "" });
			return bounds ? toDesktopPoints(bounds) : null;
		},
		resizeWindow: (id, size) =>
			input.resize ? input.resize(id, size) : resizeCaptureWindow({ id }, size),
		input,
	});
}

function portalImage(image: Electron.NativeImage): PortalImage {
	const { width, height } = image.getSize();
	return {
		width,
		height,
		crop: (rect) => portalImage(image.crop(rect)),
		resize: (size) => portalImage(image.resize({ ...size, quality: "good" })),
		toPNG: () => image.toPNG(),
		toJPEG: (quality) => image.toJPEG(quality),
	};
}

/** GNOME, KDE and other Wayland desktops, through the RemoteDesktop portal. */
function portalDesktop(): AgentDesktop | null {
	const helper = getLinuxPortalCaptureBinaryPath();
	if (!existsSync(helper)) {
		console.warn("[agent-control] The portal helper is missing:", helper);
		return null;
	}
	const desktop = new PortalDesktop({
		startHelper: () => startPortalHelper(helper),
		desktopBounds: () => {
			// Every screen, shared or not, since the Screenshot portal captures them all.
			const displays = screen.getAllDisplays();
			if (displays.length === 0) return null;
			// Some Wayland setups give Electron no screen positions, so every
			// screen sits at 0,0. Overlapping screens mean the layout is unknown.
			const overlap = displays.some((a, i) =>
				displays.some(
					(b, j) =>
						i < j &&
						a.bounds.x < b.bounds.x + b.bounds.width &&
						b.bounds.x < a.bounds.x + a.bounds.width &&
						a.bounds.y < b.bounds.y + b.bounds.height &&
						b.bounds.y < a.bounds.y + a.bounds.height,
				),
			);
			if (overlap) return null;
			const left = Math.min(...displays.map((d) => d.bounds.x));
			const top = Math.min(...displays.map((d) => d.bounds.y));
			const right = Math.max(...displays.map((d) => d.bounds.x + d.bounds.width));
			const bottom = Math.max(...displays.map((d) => d.bounds.y + d.bounds.height));
			return { x: left, y: top, width: right - left, height: bottom - top };
		},
		decodeImage: (data) => {
			const image = nativeImage.createFromBuffer(data);
			if (image.isEmpty()) throw new Error("Could not read the screenshot");
			return portalImage(image);
		},
	});
	// Ask now, while the person who turned it on is there to answer.
	desktop.prepare();
	return desktop;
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
				createMacInput(async () => {
					const program = await ensureMacInputBinary();
					return startLineHelper({
						name: "macOS input helper",
						spawn: () => spawn(program),
					});
				}),
			);
		case "x11":
			return electronDesktop(
				"X11",
				createX11Input({ toNative: toPhysical, fromNative: toDip }),
			);
		case "wayland":
			return portalDesktop();
		default:
			return null;
	}
}

/**
 * Makes a screen or window the next recording's source, as choosing it in
 * the source list would. Hyprland is not handled here: its picker chooses.
 */
export async function selectAgentRecordingSource(
	target:
		| { kind: "screen"; displayId: number; area?: ScreenPart }
		| { kind: "window"; address: string },
): Promise<boolean> {
	const displays = screen.getAllDisplays();
	if (target.kind === "screen" && target.area) {
		const { area } = target;
		const display = displays.find(({ id }) => id === target.displayId);
		if (!display || !supportsAreaCapture()) return false;
		const pick = validateAreaOnDisplay(
			{ ...area, x: display.bounds.x + area.x, y: display.bounds.y + area.y },
			display,
		);
		if (!pick) return false;
		setSelectedSource(createAreaSource(pick));
		broadcastSelectedSourceChange();
		return true;
	}
	const sources = await getDesktopSources(
		{ types: [target.kind], thumbnailSize: { width: 0, height: 0 } },
		{ strict: true },
	);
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
