/**
 * Shared description of the recording bar's menus.
 *
 * The renderer describes a menu as plain data and the main process shows it as
 * a native OS menu. Native menus are drawn by the OS outside the bar's window,
 * so the bar window never has to grow or move to fit them. That keeps one code
 * path on Wayland (where apps cannot place their own windows), X11, Windows and
 * macOS.
 */

export type HudMenuItem =
	| { kind: "heading"; label: string }
	| { kind: "separator" }
	| { kind: "action"; id: string; label: string; enabled?: boolean }
	| { kind: "check"; id: string; label: string; checked: boolean; enabled?: boolean };

/** Trigger button bounds in the HUD window's content coordinates (CSS px / DIP). */
export interface HudMenuAnchor {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface HudMenuRequest {
	anchor: HudMenuAnchor;
	items: HudMenuItem[];
}

export type HudMenuResult =
	| { status: "picked"; id: string }
	| { status: "dismissed" }
	/** The OS closed the menu before anyone could use it, or the menu could not be shown. */
	| { status: "unavailable" };

export const HUD_MENU_MAX_ITEMS = 64;
export const HUD_MENU_MAX_LABEL_LENGTH = 200;
export const HUD_MENU_MAX_ID_LENGTH = 256;
/** Gap between the menu and the top edge of its trigger. */
export const HUD_MENU_ANCHOR_GAP_DIP = 6;
/**
 * A menu that closes faster than a person can react was dismissed by the OS
 * (for example a compositor refusing the popup), not by the user.
 */
export const HUD_MENU_INSTANT_CLOSE_MS = 150;

const MAX_COORDINATE = 100_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanLabel(value: unknown): string | null {
	if (typeof value !== "string") return null;
	// Menu labels are plain text. Replace control characters, including newlines.
	let plain = "";
	for (const char of value) {
		const code = char.charCodeAt(0);
		plain += code < 0x20 || code === 0x7f ? " " : char;
	}
	const label = plain.replace(/\s+/g, " ").trim();
	if (!label) return null;
	return label.length > HUD_MENU_MAX_LABEL_LENGTH
		? `${label.slice(0, HUD_MENU_MAX_LABEL_LENGTH - 1)}…`
		: label;
}

function cleanId(value: unknown): string | null {
	if (typeof value !== "string" || !value || value.length > HUD_MENU_MAX_ID_LENGTH) {
		return null;
	}
	return value;
}

function cleanCoordinate(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE
		? value
		: null;
}

function sanitizeItem(raw: unknown): HudMenuItem | null {
	if (!isRecord(raw)) return null;
	switch (raw.kind) {
		case "separator":
			return { kind: "separator" };
		case "heading": {
			const label = cleanLabel(raw.label);
			return label ? { kind: "heading", label } : null;
		}
		case "action":
		case "check": {
			const id = cleanId(raw.id);
			const label = cleanLabel(raw.label);
			if (!id || !label) return null;
			const enabled = raw.enabled !== false;
			return raw.kind === "action"
				? { kind: "action", id, label, enabled }
				: { kind: "check", id, label, enabled, checked: raw.checked === true };
		}
		default:
			return null;
	}
}

/**
 * Validates a menu request that crossed the IPC boundary. Unknown or malformed
 * items are dropped; a request without a usable anchor or any item is rejected.
 */
export function sanitizeHudMenuRequest(raw: unknown): HudMenuRequest | null {
	if (!isRecord(raw) || !isRecord(raw.anchor) || !Array.isArray(raw.items)) return null;
	const left = cleanCoordinate(raw.anchor.left);
	const top = cleanCoordinate(raw.anchor.top);
	const right = cleanCoordinate(raw.anchor.right);
	const bottom = cleanCoordinate(raw.anchor.bottom);
	if (left === null || top === null || right === null || bottom === null) return null;

	const items: HudMenuItem[] = [];
	for (const rawItem of raw.items.slice(0, HUD_MENU_MAX_ITEMS)) {
		const item = sanitizeItem(rawItem);
		if (!item) continue;
		// Collapse leading and repeated separators so the menu never starts with a line.
		if (
			item.kind === "separator" &&
			(items.length === 0 || items[items.length - 1].kind === "separator")
		) {
			continue;
		}
		items.push(item);
	}
	while (items.length > 0 && items[items.length - 1].kind === "separator") items.pop();
	// A menu of headings only still shows: it tells the user why there is nothing to pick.
	if (!items.some((item) => item.kind !== "separator")) return null;

	return { anchor: { left, top, right, bottom }, items };
}

/**
 * Where to open the menu, relative to the HUD window. The point sits just above
 * the trigger's top-left corner. The bar lives near the bottom of the screen, so
 * Windows and Linux (X11 and Wayland) flip the menu upward to end at this point;
 * macOS slides it up to stay on screen.
 */
export function getHudMenuPopupPoint(anchor: HudMenuAnchor): { x: number; y: number } {
	return {
		x: Math.max(0, Math.round(anchor.left)),
		y: Math.max(0, Math.round(anchor.top - HUD_MENU_ANCHOR_GAP_DIP)),
	};
}

export function isInstantHudMenuClose(openedAt: number, closedAt: number): boolean {
	return closedAt - openedAt < HUD_MENU_INSTANT_CLOSE_MS;
}
