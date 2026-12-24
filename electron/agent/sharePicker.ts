import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SHARE_RECORD_FILE } from "../ipc/cursor/hyprlandShare";

// On Hyprland, every screen recording goes through xdg-desktop-portal-hyprland,
// which runs a picker program and waits for the person to choose a screen.
// xdph lets that program be replaced (screencopy:custom_picker_binary), and it
// takes the choice from a "[SELECTION]/screen:NAME" line on the picker's stdout.
// Showrun installs a small picker that answers with the screen or window an
// agent asked for, once, for a short time, and otherwise opens the usual
// hyprland-share-picker so every other app keeps its normal prompt. It also
// notes each choice, which lets Showrun follow the pointer inside a shared
// window or region (electron/ipc/cursor/hyprlandShare.ts).

/** A choice lasts this long, enough for the recorder's video and cursor sessions. */
export const SELECTION_LIFETIME_S = 45;
/** Showrun opens two portal sessions per recording: video and cursor tracking. */
export const SELECTION_USES = 2;

export type ShareTarget =
	| { kind: "screen"; monitor: string }
	/** A part of a screen, from its top left, in Hyprland's logical pixels. */
	| { kind: "region"; monitor: string; x: number; y: number; width: number; height: number }
	/** A Hyprland window address as hyprctl prints it, such as 0x55d1c0e4a2b0. */
	| { kind: "window"; address: string };

export function pickerScriptPath(userDataDir: string): string {
	return path.join(userDataDir, "bin", "showrun-share-picker");
}

export function pendingSelectionPath(env: NodeJS.ProcessEnv = process.env): string {
	const runtimeDir = env.XDG_RUNTIME_DIR?.trim() || os.tmpdir();
	return path.join(runtimeDir, "showrun", "agent-share-selection");
}

export function xdphConfigPath(env: NodeJS.ProcessEnv = process.env): string {
	const configHome =
		env.XDG_CONFIG_HOME?.trim() || path.join(env.HOME ?? os.homedir(), ".config");
	return path.join(configHome, "hypr", "xdph.conf");
}

/** The picker's selection text for a target, as xdph parses it. */
export function selectionLine(target: ShareTarget): string {
	if (target.kind !== "window") {
		if (!/^[\w.:-]+$/.test(target.monitor))
			throw new Error(`Bad monitor name "${target.monitor}"`);
		if (target.kind === "screen") return `screen:${target.monitor}`;
		const numbers = [target.x, target.y, target.width, target.height].map(Math.round);
		if (!numbers.every((value) => Number.isSafeInteger(value) && value >= 0))
			throw new Error("Bad region");
		return `region:${target.monitor}@${numbers.join(",")}`;
	}
	// xdph lists windows by the address Hyprland uses, written in decimal.
	if (!/^0x[0-9a-f]+$/i.test(target.address)) {
		throw new Error(`Bad window address "${target.address}"`);
	}
	return `window-address:${BigInt(target.address).toString(10)}`;
}

export const PICKER_SCRIPT = `#!/bin/sh
# Showrun share picker for xdg-desktop-portal-hyprland.
# Answers with the screen or window a Showrun agent asked to record, and runs
# the usual hyprland-share-picker for everything else. Either way it notes
# what was shared, so Showrun can place the pointer inside that window,
# region or monitor and zoom on it.
dir="\${XDG_RUNTIME_DIR:-/tmp}/showrun"
pending="$dir/agent-share-selection"

# Prints field N of the window in xdph's list whose field M is VALUE.
window_field() {
	printf '%s' "$XDPH_WINDOW_SHARING_LIST" | awk -v RS='\\\\[HA>\\\\]' -v key="$1" -v want="$2" -v out="$3" '
		{ n = split($0, part, /\\[H[CTE]>\\]/); if (n >= 4 && part[key] == want) { print part[out]; exit } }'
}

remember() {
	choice=$1
	address=
	case "$choice" in window:*) address=$(window_field 1 "\${choice#window:}" 4) ;; esac
	mkdir -p "$dir" 2>/dev/null && chmod 700 "$dir" 2>/dev/null
	note="$dir/${SHARE_RECORD_FILE}"
	printf 'time=%s\\nselection=%s\\naddress=%s\\n' "$(date +%s)" "$choice" "$address" > "$note.$$" 2>/dev/null &&
		mv -f "$note.$$" "$note"
}

if [ -f "$pending" ] && [ ! -L "$pending" ]; then
	now=$(date +%s)
	expires=$(sed -n 's/^expires=//p' "$pending")
	uses=$(sed -n 's/^uses=//p' "$pending")
	target=$(sed -n 's/^target=//p' "$pending")
	id=$(sed -n 's/^id=//p' "$pending")
	case "$expires$uses" in *[!0-9]*|'') expires=0; uses=0 ;; esac
	if [ "$now" -le "$expires" ] && [ "$uses" -gt 0 ] && [ -n "$target" ]; then
		if [ "$uses" -le 1 ]; then
			rm -f "$pending"
		else
			# Replace the file whole, so Showrun never reads it half written.
			printf 'expires=%s\\nuses=%s\\ntarget=%s\\nid=%s\\n' "$expires" "$((uses - 1))" "$target" "$id" > "$pending.$$" &&
				mv -f "$pending.$$" "$pending"
		fi
		case "$target" in
			screen:*|region:*)
				remember "$target"
				printf '[SELECTION]/%s\\n' "$target"
				exit 0
				;;
			window-address:*)
				handle=$(window_field 4 "\${target#window-address:}" 1)
				if [ -n "$handle" ]; then
					remember "window:$handle"
					printf '[SELECTION]/window:%s\\n' "$handle"
					exit 0
				fi
				;;
		esac
	fi
fi

output=$(hyprland-share-picker "$@")
status=$?
printf '%s\\n' "$output"
choice=$(printf '%s\\n' "$output" | sed -n 's/^.*\\[SELECTION\\][^/]*\\///p' | head -n 1)
if [ "$status" -eq 0 ] && [ -n "$choice" ]; then remember "$choice"; fi
exit "$status"
`;

/** Writes the picker into Showrun's data folder; returns its path. */
export function installPickerScript(userDataDir: string): string {
	const scriptPath = pickerScriptPath(userDataDir);
	fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
	const current = fs.existsSync(scriptPath) ? fs.readFileSync(scriptPath, "utf8") : null;
	if (current !== PICKER_SCRIPT) fs.writeFileSync(scriptPath, PICKER_SCRIPT, { mode: 0o755 });
	fs.chmodSync(scriptPath, 0o755);
	return scriptPath;
}

/**
 * Hands the next portal requests to this target. Returns the choice's id, so
 * only this choice is withdrawn later and never a newer one.
 */
export function writePendingSelection(
	target: ShareTarget,
	env: NodeJS.ProcessEnv = process.env,
	now = Date.now(),
	id: string = randomUUID(),
): string {
	const file = pendingSelectionPath(env);
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const expires = Math.floor(now / 1000) + SELECTION_LIFETIME_S;
	const body = `expires=${expires}\nuses=${SELECTION_USES}\ntarget=${selectionLine(target)}\nid=${id}\n`;
	const temporary = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(temporary, body, { mode: 0o600 });
	fs.renameSync(temporary, file);
	return id;
}

/**
 * Withdraws an unused choice so a later share by another app gets the usual
 * prompt. With an id, only that choice goes, so an earlier recording's timer
 * cannot remove a newer recording's choice.
 */
export function clearPendingSelection(env: NodeJS.ProcessEnv = process.env, id?: string): void {
	const file = pendingSelectionPath(env);
	if (id !== undefined) {
		let current: string;
		try {
			current = fs.readFileSync(file, "utf8");
		} catch {
			return;
		}
		if (current.match(/^id=(.*)$/m)?.[1] !== id) return;
	}
	fs.rmSync(file, { force: true });
}

/**
 * The picker line in xdph.conf, in a screencopy block or written flat as
 * screencopy:custom_picker_binary, with any # comment after the path left out.
 */
const PICKER_SETTING =
	/^\s*(?:screencopy:)?custom_picker_binary\s*=\s*((?:[^#\n]|##)+?)\s*(?:#(?!#).*)?$/m;

/** Hyprlang writes a literal # as ##. */
function pickerPath(match: RegExpMatchArray | null): string | undefined {
	return match?.[1]?.replace(/##/g, "#");
}

/** A path as hyprlang reads it back: # doubled. */
function hyprlangValue(value: string) {
	return value.replace(/#/g, "##");
}

/** Another copy of Showrun's own picker, such as the development build's. */
function isShowrunPicker(value: string) {
	return path.basename(value) === "showrun-share-picker";
}

/** Whether xdph already runs Showrun's picker. */
export function isPickerConfigured(scriptPath: string, env: NodeJS.ProcessEnv = process.env) {
	try {
		const config = fs.readFileSync(xdphConfigPath(env), "utf8");
		return pickerPath(config.match(PICKER_SETTING)) === scriptPath;
	} catch {
		return false;
	}
}

export function pickerConfigSnippet(scriptPath: string): string {
	return `screencopy {\n    custom_picker_binary = ${hyprlangValue(scriptPath)}\n}\n`;
}

export const PORTAL_RESTART_COMMAND = "systemctl --user restart xdg-desktop-portal-hyprland";

/**
 * Points xdph at Showrun's picker. Keeps a copy of the old file and refuses to
 * replace another custom picker, which the person set up for a reason.
 */
export function configurePicker(
	scriptPath: string,
	env: NodeJS.ProcessEnv = process.env,
): { changed: boolean; configPath: string; backupPath?: string } {
	const configPath = xdphConfigPath(env);
	const existing = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
	const current = pickerPath(existing.match(PICKER_SETTING));
	if (current === scriptPath) return { changed: false, configPath };
	if (current && !isShowrunPicker(current)) {
		throw new Error(
			`${configPath} already uses another picker (${current}). Replace that line with "custom_picker_binary = ${scriptPath}" if you want Showrun to choose screens.`,
		);
	}
	fs.mkdirSync(path.dirname(configPath), { recursive: true });
	let backupPath: string | undefined;
	if (existing) {
		backupPath = `${configPath}.showrun-backup`;
		fs.writeFileSync(backupPath, existing);
	}
	const insideScreencopy = /^(\s*screencopy\s*\{[^\n]*\n)/m;
	// Switching between the development and packaged builds swaps the path in place.
	const updated = current
		? existing.replace(PICKER_SETTING, (line) =>
				line.replace(
					/=\s*((?:[^#\n]|##)+?)(\s*(?:#(?!#).*)?)$/,
					(_whole, _path, comment: string) => `= ${hyprlangValue(scriptPath)}${comment}`,
				),
			)
		: insideScreencopy.test(existing)
			? existing.replace(
					insideScreencopy,
					(opening: string) =>
						`${opening}    custom_picker_binary = ${hyprlangValue(scriptPath)}\n`,
				)
			: `${existing}${existing && !existing.endsWith("\n") ? "\n" : ""}${pickerConfigSnippet(scriptPath)}`;
	fs.writeFileSync(configPath, updated);
	return { changed: true, configPath, backupPath };
}
