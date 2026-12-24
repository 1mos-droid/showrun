import { useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { translate } from "@/i18n/runtime";
import type { AgentStepsFile } from "@/shared/agentSteps";
import type { SavedDemoScript } from "@/shared/demoScript";
import { isUnfinished } from "../steps/plan";

type Input = {
	/** What is known about the open recording. */
	steps: AgentStepsFile | null;
	/** Saves the project. False when the person changed their mind. */
	prepare(): Promise<boolean>;
	/** Opens the list of steps, with what there is to look at. */
	showSteps(): void;
};

/** Says how the script is used, or what there is to do first. */
function announce({ path, command, isTargetUnknown }: SavedDemoScript) {
	const file = path.split(/[\\/]/).pop() ?? path;
	toast.success(translate("steps.script.saved", "Saved {{file}}", { file }), {
		duration: 15_000,
		description: isTargetUnknown
			? translate(
					"steps.script.checkRecord",
					"Open it and check “record” first. Showrun doesn't know what this recording shows.",
				)
			: translate("steps.script.how", "Shoot it again with: {{command}}", { command }),
		action: {
			label: translate("ui.showInFolder", "Show in folder"),
			onClick: () => void window.electronAPI.revealInFolder(path),
		},
	});
}

/** Saving the open demo as a script that belongs to an app's code. */
export function useSaveScript({ steps, prepare, showSteps }: Input) {
	const [isSaving, setSaving] = useState(false);
	const isBusy = useRef(false);
	const save = useLatestCallback(async () => {
		if (isBusy.current) return;
		if (steps && isUnfinished(steps)) {
			showSteps();
			toast.info(translate("steps.unfinished", "Some steps still need something first"));
			return;
		}
		isBusy.current = true;
		try {
			if (!(await prepare())) return;
			setSaving(true);
			const saved = await window.electronAPI.shootAgain?.saveScript(
				translate("steps.script.choose", "Choose where to save the script"),
			);
			if (saved) announce(saved);
		} catch (error) {
			toast.error(translate("steps.script.failed", "The script couldn't be saved"), {
				description: error instanceof Error ? error.message : String(error),
			});
		} finally {
			isBusy.current = false;
			setSaving(false);
		}
	});
	return { isSaving, save };
}
