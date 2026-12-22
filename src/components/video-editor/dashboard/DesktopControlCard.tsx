import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { DesktopControlStatus } from "@/shared/desktopControl";

const INSTALL_HINT: Record<string, string> = {
	grim: "grim",
	ydotool: "ydotool (with ydotoold running)",
	wtype: "wtype",
	tesseract: "tesseract and tesseract-data-eng, for clicking by label",
};

/**
 * The switch that lets connected agents see the screen, use the mouse and
 * keyboard, and record any window. Shown only where it works.
 */
export function DesktopControlCard() {
	const control = window.electronAPI?.desktopControl;
	const [state, setState] = useState<DesktopControlStatus>();
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState("");

	useEffect(() => {
		let cancelled = false;
		void control?.()
			.then((result) => {
				if (!cancelled) setState(result);
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [control]);

	if (!control || !state?.supported) return null;

	async function toggle(next: boolean) {
		if (!control) return;
		setBusy(true);
		setNotice("");
		try {
			const result = await control(next);
			setState(result);
			if (result.error) setNotice(result.error);
			else if (next)
				setNotice(
					"On. Agents you connected below get the desktop tools within a few seconds; no restart needed.",
				);
		} catch {
			setNotice("Could not change desktop control.");
		} finally {
			setBusy(false);
		}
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

	const missing = state.missing.filter((program) => program !== "tesseract");
	return (
		<section className="flex flex-col gap-2 rounded-xl border border-separator p-3 text-sm">
			<div className="flex items-start gap-3">
				<div className="flex flex-1 flex-col gap-1">
					<span className="font-semibold">Desktop control</span>
					<span className="text-xs leading-relaxed text-muted-foreground">
						Lets agents you connect here take screenshots, click, type and record any
						screen or window. It works with Claude, Cursor, VS Code, Gemini CLI and the
						other apps below, with nothing to set up in them.
					</span>
				</div>
				<Switch
					aria-label="Desktop control"
					checked={state.enabled}
					disabled={busy || state.forced}
					onCheckedChange={(next) => void toggle(next)}
				/>
			</div>
			{state.forced && (
				<p className="text-xs text-muted-foreground">
					Turned on by SHOWRUN_AGENT_CONTROL when Showrun started.
				</p>
			)}
			{state.enabled && missing.length > 0 && (
				<p className="text-xs text-warning">
					Install {missing.map((program) => INSTALL_HINT[program] ?? program).join(", ")}{" "}
					for clicks, typing and screenshots to work.
				</p>
			)}
			{state.enabled && state.missing.includes("tesseract") && (
				<p className="text-xs text-muted-foreground">Install {INSTALL_HINT.tesseract}.</p>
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
