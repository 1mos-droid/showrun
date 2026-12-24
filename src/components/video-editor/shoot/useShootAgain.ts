import { useCallback, useEffect, useRef, useState } from "react";
import { useShootStatus } from "@/components/shoot-again/useShootStatus";
import { toast } from "@/components/ui/toast";
import { translate } from "@/i18n/runtime";
import type { ReshootReport } from "@/shared/reshootReport";
import { isOver, type ShootStatus } from "@/shared/shootAgain";
import { useTakeSteps } from "./useTakeSteps";

type Input = {
	/** The recording of the open project. */
	videoPath: string | null;
	projectPath: string | null;
	/** The project is there to be looked at. */
	isReady: boolean;
	/** Stops the preview and saves the project. False when the person changed their mind. */
	prepare(): Promise<boolean>;
	/** Resolves to true once the project is open. */
	openProject(projectPath: string): Promise<unknown>;
};

type Result = { projectPath: string; report: ReshootReport };

/** Says that a new take is ready, with a button for one that isn't open. */
function announce({ projectPath, report }: Result, open?: () => void) {
	const file = projectPath.split(/[\\/]/).pop() ?? projectPath;
	const name = file.replace(/\.[^.]+$/, "");
	const count = report.notes.filter(({ check }) => check).length;
	toast.success(translate("shootAgain.ready", "“{{name}}” is ready", { name }), {
		duration: open ? 30_000 : 12_000,
		description: count
			? translate("shootAgain.toCheck", "Things to check: {{count}}", { count })
			: translate("shootAgain.allMoved", "All your edits moved to it."),
		...(open ? { action: { label: translate("shootAgain.open", "Open"), onClick: open } } : {}),
	});
}

/** Tells once how it ended. */
function useEnding(
	status: ShootStatus | null,
	isWaiting: boolean,
	{ projectPath, isReady, openProject }: Input,
) {
	const told = useRef(0);
	useEffect(() => {
		if (!status || !isOver(status) || status.seen || told.current >= status.version) return;
		const { version, phase, asks, result, inBrowser, message } = status;
		const isElsewhere = result !== undefined && result.projectPath !== projectPath;
		if (isElsewhere) {
			// After a recording the editor opens the new project by itself.
			if (!inBrowser || asks === "agent") return;
		} else if (!isReady || (!result && asks === "agent")) return;
		told.current = version;
		void window.electronAPI.shootAgain?.seen(version).catch(() => undefined);
		if (isElsewhere) {
			const open = () => openProject(result.projectPath);
			// Whoever closed the dialog does something else meanwhile.
			if (!isWaiting) announce(result, open);
			else void open().then((isOpen) => announce(result, isOpen ? undefined : open));
		} else if (result) announce(result);
		else if (phase === "stopped")
			toast.info(translate("shootAgain.stopped", "Stopped. Your project is as it was."));
		else
			toast.error(translate("shootAgain.failed", "The demo couldn't be shot again"), {
				description: message,
			});
	}, [status, isWaiting, projectPath, isReady, openProject]);
}

/** Shooting the open demo again: whether that is possible, its dialog, and how it ended. */
export function useShootAgain(input: Input) {
	const { prepare } = input;
	const steps = useTakeSteps(input.videoPath);
	const status = useShootStatus();
	const [isOpen, setOpen] = useState(false);
	const isPreparing = useRef(false);

	const { version = 0, phase, asks } = status ?? {};
	/** Someone started it here, and the editor is still there. */
	const isWorking =
		asks === "person" && (phase === "reading" || phase === "playing" || phase === "saving");
	useEnding(status, isOpen, input);
	const openedAt = useRef(0);
	useEffect(() => {
		// It ended, or the recording bar takes over.
		if (asks === "person" && !isWorking && version > openedAt.current) setOpen(false);
	}, [asks, isWorking, version]);

	const begin = useCallback(async () => {
		if (isPreparing.current) return;
		isPreparing.current = true;
		try {
			if (!isWorking && !(await prepare())) return;
			openedAt.current = version;
			setOpen(true);
		} finally {
			isPreparing.current = false;
		}
	}, [isWorking, version, prepare]);
	const close = useCallback(() => setOpen(false), []);

	return {
		/** What is known about the open recording. */
		steps,
		isPossible: Boolean(window.electronAPI?.shootAgain && steps?.steps.length),
		isReady: input.isReady,
		status,
		isWorking,
		isOpen,
		begin,
		close,
	};
}

export type ShootAgainControls = ReturnType<typeof useShootAgain>;
