import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getHyprlandSocketPath, queryHyprland, type ScreenPoint } from "./linuxWaylandPointer";

// On Hyprland the screen-share portal records whatever the person picks: a
// monitor, one window, a workspace or a drawn region. Chromium only hands
// Showrun an opaque stream, so the cursor can only be placed in the recording
// once Showrun knows what was picked and where it is on the desktop.
//
// Showrun's share picker (electron/agent/sharePicker.ts) writes each choice to
// a small file. This module reads that choice, follows the picked thing in
// Hyprland's layout (windows move and resize while recording), and maps the
// Hyprland cursor into it. Everything here is in Hyprland's global logical
// coordinates, the same space j/cursorpos reports.

/** What the person shared through xdg-desktop-portal-hyprland. */
export type HyprlandShare =
	| { kind: "screen"; monitor: string }
	/** Hyprland's window address, such as 0x55d1c0e4a2b0. */
	| { kind: "window"; address: string }
	/** A rectangle drawn on one monitor, in that monitor's logical pixels. */
	| { kind: "region"; monitor: string; x: number; y: number; width: number; height: number }
	| { kind: "workspace"; id?: number; name?: string };

export type ShareRect = { x: number; y: number; width: number; height: number };

export type ShareMonitor = ShareRect & {
	id?: number;
	name: string;
	/** Physical pixels per logical pixel. */
	scale: number;
	activeWorkspaceId?: number;
	specialWorkspaceId?: number;
};

export type ShareClient = ShareRect & {
	address: string;
	workspaceId?: number;
	workspaceName?: string;
	monitorId?: number;
	visible: boolean;
};

export type ShareWorkspace = { id: number; name: string; monitor: string };

/** A choice older than this belongs to some earlier share. */
const SHARE_RECORD_MAX_AGE_S = 120;
/** The picker's clock is whole seconds; allow for that and a slow picker. */
const SHARE_RECORD_SLACK_S = 2;
const TRACK_INTERVAL_MS = 250;

export const SHARE_RECORD_FILE = "last-share-selection";

export function shareRecordPath(env: NodeJS.ProcessEnv = process.env): string {
	const runtimeDir = env.XDG_RUNTIME_DIR?.trim() || os.tmpdir();
	return path.join(runtimeDir, "showrun", SHARE_RECORD_FILE);
}

const finite = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value);

function decimalToAddress(decimal: string): string | null {
	if (!/^\d{1,20}$/.test(decimal)) return null;
	const value = BigInt(decimal);
	return value > 0n && value < 2n ** 64n ? `0x${value.toString(16)}` : null;
}

function sameAddress(a: string, b: string) {
	try {
		return BigInt(a) === BigInt(b);
	} catch {
		return false;
	}
}

/**
 * Reads the text after `[SELECTION]<flags>/`, as xdph parses it. A window
 * choice names a toplevel handle that means nothing outside the portal, so
 * the picker also records the window's Hyprland address (decimal).
 */
export function parseShareSelection(selection: string, address = ""): HyprlandShare | null {
	const screen = selection.match(/^screen:([\w.:-]+)$/);
	if (screen) return { kind: "screen", monitor: screen[1] };

	if (/^window:\d+$/.test(selection)) {
		const hex = decimalToAddress(address.trim());
		return hex ? { kind: "window", address: hex } : null;
	}

	const region = selection.match(/^region:([\w.:-]+)@(\d+),(\d+),(\d+),(\d+)$/);
	if (region) {
		const [x, y, width, height] = region.slice(2).map(Number);
		if (width <= 0 || height <= 0) return null;
		return { kind: "region", monitor: region[1], x, y, width, height };
	}

	const workspaceId = selection.match(/^workspace-id:(\d{1,15})$/);
	if (workspaceId) return { kind: "workspace", id: Number(workspaceId[1]) };
	const workspace = selection.match(/^workspace:([\w.:-]+)$/);
	if (workspace) return { kind: "workspace", name: workspace[1] };
	return null;
}

/** The picker's record, if it was written for a share that started at `notBeforeMs` or later. */
export function parseShareRecord(text: string, notBeforeMs: number, nowMs = Date.now()) {
	const field = (name: string) =>
		text.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1]?.trim() ?? "";
	const time = Number(field("time"));
	if (!Number.isSafeInteger(time)) return null;
	const nowS = nowMs / 1000;
	if (time < notBeforeMs / 1000 - SHARE_RECORD_SLACK_S) return null;
	if (time > nowS + SHARE_RECORD_SLACK_S || nowS - time > SHARE_RECORD_MAX_AGE_S) return null;
	return parseShareSelection(field("selection"), field("address"));
}

/** Reads the newest choice from Showrun's picker, or null when there is none for this share. */
export function readShareRecord(
	notBeforeMs: number,
	env: NodeJS.ProcessEnv = process.env,
	nowMs = Date.now(),
): HyprlandShare | null {
	const file = shareRecordPath(env);
	try {
		const stat = fs.lstatSync(file);
		if (!stat.isFile() || stat.size > 4096) return null;
		if (typeof process.getuid === "function" && stat.uid !== process.getuid()) return null;
		return parseShareRecord(fs.readFileSync(file, "utf8"), notBeforeMs, nowMs);
	} catch {
		return null;
	}
}

function parseJsonArray(response: string | null): Record<string, unknown>[] {
	if (!response) return [];
	try {
		const parsed: unknown = JSON.parse(response);
		return Array.isArray(parsed)
			? parsed.filter((entry): entry is Record<string, unknown> =>
					Boolean(entry && typeof entry === "object"),
				)
			: [];
	} catch {
		return [];
	}
}

/** Monitors from j/monitors, sized in logical pixels. */
export function parseShareMonitors(response: string | null): ShareMonitor[] {
	const monitors: ShareMonitor[] = [];
	for (const raw of parseJsonArray(response)) {
		const { name, x, y, width, height, scale, transform } = raw;
		if (typeof name !== "string" || ![x, y, width, height, scale].every(finite)) continue;
		if ((scale as number) <= 0) continue;
		// Odd transforms rotate the output by 90 or 270 degrees.
		const rotated = finite(transform) && transform % 2 === 1;
		const active = raw.activeWorkspace as { id?: unknown } | undefined;
		const special = raw.specialWorkspace as { id?: unknown } | undefined;
		monitors.push({
			name,
			...(finite(raw.id) ? { id: raw.id } : {}),
			x: x as number,
			y: y as number,
			width: ((rotated ? height : width) as number) / (scale as number),
			height: ((rotated ? width : height) as number) / (scale as number),
			scale: scale as number,
			...(finite(active?.id) ? { activeWorkspaceId: active.id } : {}),
			// Hyprland reports 0 when no special workspace is open.
			...(finite(special?.id) && special.id !== 0 ? { specialWorkspaceId: special.id } : {}),
		});
	}
	return monitors;
}

/** Windows from j/clients with their place on the desktop. */
export function parseShareClients(response: string | null, monitors: ShareMonitor[]) {
	const clients: ShareClient[] = [];
	for (const raw of parseJsonArray(response)) {
		const { address } = raw;
		const at = raw.at as unknown[] | undefined;
		const size = raw.size as unknown[] | undefined;
		if (typeof address !== "string" || !/^0x[0-9a-f]+$/i.test(address)) continue;
		if (!Array.isArray(at) || !Array.isArray(size) || ![...at, ...size].every(finite)) continue;
		const [x, y] = at as number[];
		const [width, height] = size as number[];
		if (width <= 0 || height <= 0) continue;
		const workspace = raw.workspace as { id?: unknown; name?: unknown } | undefined;
		const workspaceId = finite(workspace?.id) ? workspace.id : undefined;
		const monitorId = finite(raw.monitor) ? raw.monitor : undefined;
		const monitor = monitors.find((entry) => entry.id === monitorId);
		// A window counts as on screen when its workspace is the one its monitor
		// shows. Unknown workspace data is treated as visible.
		const shown =
			!monitor ||
			workspaceId === undefined ||
			monitor.activeWorkspaceId === undefined ||
			workspaceId === monitor.activeWorkspaceId ||
			workspaceId === monitor.specialWorkspaceId;
		clients.push({
			address,
			x,
			y,
			width,
			height,
			...(workspaceId !== undefined ? { workspaceId } : {}),
			...(typeof workspace?.name === "string" ? { workspaceName: workspace.name } : {}),
			...(monitorId !== undefined ? { monitorId } : {}),
			visible: raw.mapped !== false && raw.hidden !== true && shown,
		});
	}
	return clients;
}

export function parseShareWorkspaces(response: string | null): ShareWorkspace[] {
	const workspaces: ShareWorkspace[] = [];
	for (const raw of parseJsonArray(response)) {
		if (finite(raw.id) && typeof raw.name === "string" && typeof raw.monitor === "string")
			workspaces.push({ id: raw.id, name: raw.name, monitor: raw.monitor });
	}
	return workspaces;
}

function monitorRect(monitor: ShareMonitor): ShareRect {
	return { x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height };
}

/**
 * Where the shared thing is on the desktop right now, or null when it is not
 * on screen (a window on a hidden workspace, a monitor that went away).
 */
export function shareRect(
	share: HyprlandShare,
	monitors: ShareMonitor[],
	clients: ShareClient[] = [],
	workspaces: ShareWorkspace[] = [],
): ShareRect | null {
	if (share.kind === "screen") {
		const monitor = monitors.find((entry) => entry.name === share.monitor);
		return monitor ? monitorRect(monitor) : null;
	}
	if (share.kind === "region") {
		const monitor = monitors.find((entry) => entry.name === share.monitor);
		if (!monitor) return null;
		return {
			x: monitor.x + share.x,
			y: monitor.y + share.y,
			width: share.width,
			height: share.height,
		};
	}
	if (share.kind === "window") {
		const client = clients.find((entry) => sameAddress(entry.address, share.address));
		return client?.visible
			? { x: client.x, y: client.y, width: client.width, height: client.height }
			: null;
	}
	const workspace = workspaces.find((entry) =>
		share.id !== undefined ? entry.id === share.id : entry.name === share.name,
	);
	const monitor = workspace && monitors.find((entry) => entry.name === workspace.monitor);
	// A workspace is only where the pointer can be while its monitor shows it.
	return monitor && monitor.activeWorkspaceId === workspace.id ? monitorRect(monitor) : null;
}

/**
 * Without a picker record, a window share is recognised by its first frame:
 * the window's size in physical pixels. Only an exact, unique match counts,
 * so two same-sized windows never get mixed up.
 */
export function findWindowForFrame(
	frame: unknown,
	clients: ShareClient[],
	monitors: ShareMonitor[],
): string | null {
	const { width, height } = (frame ?? {}) as { width?: unknown; height?: unknown };
	if (!finite(width) || !finite(height) || width <= 0 || height <= 0) return null;
	const matches = clients.filter((client) => {
		if (!client.visible) return false;
		const scale = monitors.find((entry) => entry.id === client.monitorId)?.scale ?? 1;
		return (
			Math.abs(Math.round(client.width * scale) - width) <= 1 &&
			Math.abs(Math.round(client.height * scale) - height) <= 1
		);
	});
	return matches.length === 1 ? matches[0].address : null;
}

export function isPointInRect(point: ScreenPoint, rect: ShareRect) {
	return (
		point.x >= rect.x &&
		point.y >= rect.y &&
		point.x < rect.x + rect.width &&
		point.y < rect.y + rect.height
	);
}

export function normalizePointInRect(point: ScreenPoint, rect: ShareRect) {
	const clamp = (value: number) => Math.min(1, Math.max(0, value));
	return {
		cx: clamp((point.x - rect.x) / Math.max(1, rect.width)),
		cy: clamp((point.y - rect.y) / Math.max(1, rect.height)),
	};
}

export type HyprlandLayout = {
	monitors: ShareMonitor[];
	clients: ShareClient[];
	workspaces: ShareWorkspace[];
};

export async function readHyprlandLayout(
	env: NodeJS.ProcessEnv = process.env,
	options: { clients?: boolean; workspaces?: boolean } = {},
): Promise<HyprlandLayout | null> {
	const socketPath = getHyprlandSocketPath(env);
	if (!socketPath) return null;
	const [monitorsReply, clientsReply, workspacesReply] = await Promise.all([
		queryHyprland(socketPath, "j/monitors"),
		options.clients ? queryHyprland(socketPath, "j/clients") : Promise.resolve(null),
		options.workspaces ? queryHyprland(socketPath, "j/workspaces") : Promise.resolve(null),
	]);
	if (!monitorsReply) return null;
	const monitors = parseShareMonitors(monitorsReply);
	return {
		monitors,
		clients: parseShareClients(clientsReply, monitors),
		workspaces: parseShareWorkspaces(workspacesReply),
	};
}

/** Finds the one window whose size matches a share's first frame. */
export async function identifyWindowShareFromFrame(
	frame: unknown,
	env: NodeJS.ProcessEnv = process.env,
): Promise<HyprlandShare | null> {
	const layout = await readHyprlandLayout(env, { clients: true }).catch(() => null);
	if (!layout) return null;
	const address = findWindowForFrame(frame, layout.clients, layout.monitors);
	return address ? { kind: "window", address } : null;
}

/**
 * Follows a share's place on the desktop until stopped. `onRect` gets null
 * while it is off screen, and whenever Hyprland cannot be asked. `onClosed` runs
 * once, when a shared window that was there isn't any more.
 */
export function trackHyprlandShare(
	share: HyprlandShare,
	onRect: (rect: ShareRect | null) => void,
	onClosed: () => void = () => undefined,
	env: NodeJS.ProcessEnv = process.env,
): () => void {
	let stopped = false;
	let busy = false;
	let isThere = false;
	const needs = {
		clients: share.kind === "window",
		workspaces: share.kind === "workspace",
	};
	const refresh = async () => {
		if (stopped || busy) return;
		busy = true;
		try {
			const layout = await readHyprlandLayout(env, needs).catch(() => null);
			if (stopped) return;
			onRect(
				layout
					? shareRect(share, layout.monitors, layout.clients, layout.workspaces)
					: null,
			);
			// Without any window at all, Hyprland didn't answer: Showrun has one itself.
			if (share.kind !== "window" || !layout?.clients.length) return;
			const wasThere = isThere;
			isThere = layout.clients.some((entry) => sameAddress(entry.address, share.address));
			if (wasThere && !isThere) onClosed();
		} finally {
			busy = false;
		}
	};
	void refresh();
	const timer = setInterval(() => void refresh(), TRACK_INTERVAL_MS);
	return () => {
		stopped = true;
		clearInterval(timer);
	};
}
