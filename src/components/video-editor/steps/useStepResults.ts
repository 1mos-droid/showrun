import { useEffect, useMemo, useRef } from "react";
import { toast } from "@/components/ui/toast";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { translate } from "@/i18n/runtime";
import { copyTextToClipboard } from "@/lib/clipboard";
import type { AgentStepsFile } from "@/shared/agentSteps";
import { lengthOf, sum } from "../reshoot/spans";
import type { useTimelineState } from "../state/useTimelineState";
import type { CaptionCue } from "../types";
import { chaptersOf, listChapters } from "./chapters";
import { captionsFromNotes, followNotes, showNotes } from "./noteCaptions";
import type { TakeSteps } from "./useTakeSteps";
import type { useWaitingTime } from "./useWaitingTime";
import { findWaits } from "./waits";

type Input = {
	take: TakeSteps;
	timeline: ReturnType<typeof useTimelineState>;
	/** Someone looks at the steps. */
	isOpen: boolean;
	cutWaits: ReturnType<typeof useWaitingTime>["cutWaits"];
};

const NO_CAPTIONS: CaptionCue[] = [];

/** What a take's steps are good for besides shooting it again. */
export function useStepResults({ take, timeline, isOpen, cutWaits }: Input) {
	const { file, findStill } = take;
	const { clipRegions, annotationRegions, audioRegions, autoCaptions, autoCaptionSettings } =
		timeline;
	const steps = file?.steps;
	const still = file?.still;
	const captions = autoCaptionSettings.enabled ? autoCaptions : NO_CAPTIONS;

	/** How much waiting time is still in the video. Null while that isn't known. */
	const waitingMs = useMemo(() => {
		if (!isOpen || !steps || !still) return null;
		const edit = { clipRegions, annotationRegions, audioRegions };
		return sum(findWaits({ steps, still }, edit, captions).map(lengthOf));
	}, [isOpen, steps, still, clipRegions, annotationRegions, audioRegions, captions]);
	const chapters = useMemo(
		() => (isOpen && steps ? chaptersOf(steps, clipRegions) : []),
		[isOpen, steps, clipRegions],
	);
	const notes = useMemo(
		() => (isOpen && steps ? captionsFromNotes(steps, clipRegions).length : 0),
		[isOpen, steps, clipRegions],
	);
	const areNotesShown = showNotes(captions);

	const last = useRef<AgentStepsFile | null>(file);
	const follow = useLatestCallback((before: AgentStepsFile, now: AgentStepsFile) => {
		const next = followNotes(autoCaptions, before.steps, now.steps, clipRegions);
		if (next) timeline.setAutoCaptions(next);
	});
	useEffect(() => {
		const before = last.current;
		last.current = file;
		if (before && file && before !== file) follow(before, file);
	}, [file, follow]);

	const showNotesAsCaptions = useLatestCallback(() => {
		if (!steps) return;
		const { setAutoCaptions, setAutoCaptionSettings } = timeline;
		setAutoCaptions(captionsFromNotes(steps, clipRegions));
		setAutoCaptionSettings({ ...autoCaptionSettings, enabled: true });
		toast.success(translate("steps.captions.done", "Your notes are captions now"), {
			duration: 9000,
			...(autoCaptions.length
				? {
						description: translate(
							"steps.captions.replaced",
							"They take the place of the captions from before.",
						),
					}
				: {}),
			action: {
				label: translate("steps.undo", "Undo"),
				onClick: () => {
					setAutoCaptions(autoCaptions);
					setAutoCaptionSettings(autoCaptionSettings);
				},
			},
		});
	});
	const copyChapters = useLatestCallback(async () => {
		try {
			await copyTextToClipboard(listChapters(chapters));
			toast.success(
				translate("steps.chapters.copied", "Copied the chapters with their times"),
			);
		} catch {
			toast.error(translate("steps.chapters.notCopied", "The chapters couldn't be copied"));
		}
	});
	const cutWaiting = useLatestCallback(async () => {
		cutWaits(await findStill());
	});

	return useMemo(
		() => ({
			waitingMs,
			notes,
			areNotesShown,
			chapters,
			findStill,
			cutWaiting,
			showNotesAsCaptions,
			copyChapters,
		}),
		[
			waitingMs,
			notes,
			areNotesShown,
			chapters,
			findStill,
			cutWaiting,
			showNotesAsCaptions,
			copyChapters,
		],
	);
}

export type StepResults = ReturnType<typeof useStepResults>;
