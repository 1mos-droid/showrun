import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SettingsRow } from "../SettingsRow";
import { useDesktopControl } from "./useDesktopControl";

export const INSTALL_HINT: Record<string, string> = {
	xdotool: "xdotool",
	grim: "grim",
	ydotool: "ydotool (with ydotoold running)",
	wtype: "wtype",
};

/**
 * The switch that lets connected agents see the screen, use the mouse and
 * keyboard, and record any window.
 */
export function DesktopControlCard() {
	const { state, isBusy: busy, change } = useDesktopControl();
	const [notice, setNotice] = useState("");

	if (!state) return null;

	async function toggle(next: boolean) {
		setNotice("");
		const result = await change(next);
		if (!result) setNotice("Could not change desktop control.");
		else if (result.error) setNotice(result.error);
		else if (next)
			setNotice(
				"On. Agents you connected below get the desktop tools within a few seconds; no restart needed.",
			);
	}

	async function copyLocalSetup() {
		if (!state?.local) return;
		const result = await window.electronAPI
			.writeClipboardText(state.local.lmStudio)
			.catch(() => ({ success: false }));
		setNotice(
			result.success
				? "Copied. In LM Studio, open the Program tab, choose Install > Edit mcp.json and paste it. Keep it private: it contains your access token."
				: "Copy failed.",
		);
	}

	return (
		<section className="settings-item flex flex-col gap-2 rounded-xl border border-separator px-3 py-2 text-sm">
			<SettingsRow
				descriptionInline
				title="Desktop control"
				description="Lets agents you connect here take screenshots, click, type and record any screen or window. It works with Claude, Cursor, VS Code, Gemini CLI and the other apps below, with nothing to set up in them."
			>
				<Switch
					aria-label="Desktop control"
					checked={state.enabled && state.supported}
					disabled={busy || state.forced || !state.supported}
					onCheckedChange={(next) => void toggle(next)}
				/>
			</SettingsRow>
			{state.unsupported && (
				<p className="text-xs text-muted-foreground">{state.unsupported}</p>
			)}
			{state.desktop === "wayland" && state.enabled && (
				<p className="text-xs text-muted-foreground">
					Your desktop asks once to allow remote control and screenshots. When an agent
					records, you pick the screen or window in the system's sharing dialog.
				</p>
			)}
			{state.desktop === "macos" && state.enabled && (
				<p className="text-xs text-muted-foreground">
					macOS asks once to let Showrun control your computer: allow it in System
					Settings &gt; Privacy &amp; Security &gt; Accessibility.
				</p>
			)}
			{state.hasHiddenScreen && (
				<p className="text-xs text-muted-foreground">
					An agent works on a hidden screen now, and your own screen stays yours. Turning
					this off closes it.
				</p>
			)}
			{state.forced && (
				<p className="text-xs text-muted-foreground">
					Turned on by SHOWRUN_AGENT_CONTROL when Showrun started.
				</p>
			)}
			{state.enabled && state.missing.length > 0 && (
				<p className="text-xs text-warning">
					Install{" "}
					{state.missing.map((program) => INSTALL_HINT[program] ?? program).join(", ")}{" "}
					for clicks, typing and screenshots to work.
				</p>
			)}
			{state.running && state.local && (
				<div className="flex items-center gap-2">
					<span className="flex-1 text-xs text-muted-foreground">
						Using a local model in LM Studio? Copy its setup, which uses a smaller set
						of tools.
					</span>
					<Button size="sm" variant="secondary" disabled={busy} onPress={copyLocalSetup}>
						Copy LM Studio setup
					</Button>
				</div>
			)}
			{(notice || (state.enabled && state.error)) && (
				<p role="status" className="text-xs">
					{notice || state.error}
				</p>
			)}
		</section>
	);
}
