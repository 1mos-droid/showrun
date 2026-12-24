import { useEffect, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { translate } from "@/i18n/runtime";
import type { AgentStepsFile } from "@/shared/agentSteps";
import type { StillParts } from "@/shared/takeSteps";
import { applyDraft } from "../hooks/agentTimeline";
import { isAct } from "../reshoot/matchSteps";
import type { useTimelineState } from "../state/useTimelineState";
import {
	type ClipRegion,
	getClipSourceStartMs,
	mapSourceTimeToTimelineTime,
	mapTimelineTimeToSourceTime,
} from "../types";
import { sayDuration } from "./clock";
import type { TakeSteps } from "./useTakeSteps";
import { type Cut, cutOut, findWaits, putBackCut, type TimelineEdit } from "./waits";

type Input = {
	take: TakeSteps;
	timeline: ReturnType<typeof useTimelineState>;
	/** The layer that the next text or picture goes to. */
	nextLayer: { current: number };
	sourcePath: string | null;
	isSavedProject: boolean;
	/** The preview shows the recording. */
	isReady: boolean;
	isExporting: boolean;
	hasWebcam: boolean;
	/** How long the recording is. */
	durationMs: number;
	/** Where the video is, on its timeline. */
	currentMs: number;
	seek(ms: number): void;
	/** Automatic zooms can be made by now. */
	areTypedPlacesKnown: boolean;
	/** The recording that has all its automatic zooms. */
	zoomsSettledFor: string | null;
	/** Whether an agent's new recording gets shorter by itself. */
	isAutomatic: boolean;
	setAutomatic(isAutomatic: boolean): void;
};

/** Looking for waiting time in a longer recording would keep everyone waiting. */
const LONGEST_MS = 15 * 60_000;
/** Whatever takes longer than this is left out. */
const PATIENCE_MS = 90_000;
/** Zooms come right away, unless nothing is known about the pointer. */
const ZOOMS_MS = 6000;

const isMadeByAgent = (file: AgentStepsFile | null) =>
	file !== null && !file.clicksOnly && file.steps.some(isAct);

/** Whether nobody has edited a new recording yet, apart from its zooms. */
export function isUntouched(
	{
		clipRegions,
		annotationRegions,
		audioRegions,
		autoCaptions,
	}: Pick<
		Input["timeline"],
		"clipRegions" | "annotationRegions" | "audioRegions" | "autoCaptions"
	>,
	durationMs: number,
): boolean {
	const [clip, ...others] = clipRegions;
	return (
		clip !== undefined &&
		!others.length &&
		clip.startMs === 0 &&
		Math.abs(clip.endMs - durationMs) <= 1 &&
		getClipSourceStartMs(clip) === 0 &&
		clip.speed === 1 &&
		!clip.muted &&
		!annotationRegions.length &&
		!audioRegions.length &&
		!autoCaptions.length
	);
}

/**
 * Cuts waiting time out of the open video: when someone asks for it, and by
 * itself out of what an agent has just recorded.
 */
export function useWaitingTime(input: Input) {
	const { take, timeline, sourcePath, isReady, isExporting, durationMs, currentMs } = input;
	const { areTypedPlacesKnown } = input;
	const { file, isLoaded, findStill } = take;
	const [settledFor, setSettledFor] = useState<string | null>(null);
	/** The recording that isn't waiting for zooms any more. */
	const [zoomsLateFor, setZoomsLateFor] = useState<string | null>(null);
	/** The picture to stay at, once the preview has the new clips. */
	const place = useRef<{ clips: ClipRegion[]; ms: number } | null>(null);

	const apply = useLatestCallback((edit: TimelineEdit) => {
		if (currentMs > 0)
			place.current = {
				clips: edit.clipRegions,
				ms: mapSourceTimeToTimelineTime(
					mapTimelineTimeToSourceTime(currentMs, timeline.clipRegions),
					edit.clipRegions,
				),
			};
		applyDraft({ t: timeline, nextLayer: input.nextLayer }, edit);
	});
	const seek = useLatestCallback(input.seek);
	useEffect(() => {
		const target = place.current;
		if (target?.clips !== timeline.clipRegions) return;
		place.current = null;
		seek(target.ms);
	}, [timeline.clipRegions, seek]);

	const putBack = useLatestCallback((cut: Cut) => {
		const before = putBackCut(timeline, cut);
		if (before) apply(before);
		else
			toast.info(
				translate(
					"steps.waits.changed",
					"The clips have changed since. Undo your changes to bring the waiting time back.",
				),
			);
	});

	const cutWaits = useLatestCallback((still: StillParts, isByItself = false): Cut | null => {
		if (!file) return null;
		const captions = timeline.autoCaptionSettings.enabled ? timeline.autoCaptions : [];
		const cut = cutOut(timeline, findWaits({ steps: file.steps, still }, timeline, captions));
		if (!cut.cutMs) return null;
		apply(cut.after);
		toast.success(
			translate("steps.waits.done", "Cut {{time}} of waiting", {
				time: sayDuration(cut.cutMs),
			}),
			{
				duration: 9000,
				action: {
					label: isByItself
						? translate("steps.waits.turnOff", "Turn off")
						: translate("steps.undo", "Undo"),
					onClick: () => {
						if (isByItself) input.setAutomatic(false);
						putBack(cut);
					},
				},
			},
		);
		return cut;
	});

	const isNew =
		input.isAutomatic &&
		sourcePath !== null &&
		settledFor !== sourcePath &&
		!input.isSavedProject &&
		!input.hasWebcam;
	const isWanted = isNew && isLoaded && isMadeByAgent(file);
	const still = file?.still;
	const areZoomsSettled = input.zoomsSettledFor === sourcePath || zoomsLateFor === sourcePath;

	useEffect(() => {
		if (!isWanted || !sourcePath) return;
		void findStill();
		const timer = setTimeout(() => setSettledFor(sourcePath), PATIENCE_MS);
		return () => clearTimeout(timer);
	}, [isWanted, sourcePath, findStill]);
	useEffect(() => {
		if (!isWanted || !still || !areTypedPlacesKnown || !sourcePath) return;
		const timer = setTimeout(() => setZoomsLateFor(sourcePath), ZOOMS_MS);
		return () => clearTimeout(timer);
	}, [isWanted, still, areTypedPlacesKnown, sourcePath]);
	useEffect(() => {
		if (!isWanted || !isReady || !durationMs) return;
		const isPossible =
			durationMs <= LONGEST_MS && !isExporting && isUntouched(timeline, durationMs);
		if (isPossible && (!still || !areZoomsSettled)) return;
		setSettledFor(sourcePath);
		if (isPossible && still) cutWaits(still, true);
	}, [
		isWanted,
		isReady,
		isExporting,
		durationMs,
		still,
		areZoomsSettled,
		timeline,
		sourcePath,
		cutWaits,
	]);

	return {
		/** A new recording may still get shorter by itself. */
		isPreparing: isNew && (!isLoaded || isWanted),
		cutWaits,
	};
}
