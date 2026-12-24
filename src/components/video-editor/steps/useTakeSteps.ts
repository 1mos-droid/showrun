import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { translate } from "@/i18n/runtime";
import {
	type AgentStepPoint,
	type AgentStepsFile,
	areUnread,
	type StepTarget,
} from "@/shared/agentSteps";
import { applyStepsChange, type StillParts, type TakeStepsChange } from "@/shared/takeSteps";
import { typedTexts } from "../timeline/zoomClusters";

type Take = {
	videoPath: string;
	/** As it was last saved. */
	saved: AgentStepsFile;
	/** Changes that are on their way. They already show. */
	changes: TakeStepsChange[];
};

/** This many pictures of a take are kept, so that coming back to a step is quick. */
const MOST_PICTURES = 40;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** How the open recording was made, and what the next take does. */
export function useTakeSteps(videoPath: string | null) {
	const api = window.electronAPI?.takeSteps;
	const [take, setTake] = useState<Take | null>(null);
	/** The recording that is known to have steps, or none. */
	const [loadedFor, setLoadedFor] = useState<string | null>(null);
	const [reading, setReading] = useState<string | null>(null);
	/** The same, for whoever asks while it still reads. */
	const underWay = useRef<{ videoPath: string; done: Promise<AgentStepsFile | null> } | null>(
		null,
	);
	const pictures = useRef(new Map<string, Promise<string>>());

	useEffect(() => {
		if (!api || !videoPath) return;
		let isCurrent = true;
		void api
			.load(videoPath)
			.catch((error) => {
				console.warn("Could not load the steps of this recording:", error);
				return null;
			})
			.then((saved) => {
				if (!isCurrent) return;
				setTake(saved && { videoPath, saved, changes: [] });
				setLoadedFor(videoPath);
			});
		return () => {
			isCurrent = false;
			pictures.current.clear();
		};
	}, [api, videoPath]);

	const file = useMemo(
		() =>
			take?.videoPath === videoPath
				? take.changes.reduce(applyStepsChange, take.saved)
				: null,
		[take, videoPath],
	);

	const steps = file?.steps;
	/** Where text was typed, as far as that is known. */
	const typed = useMemo(() => typedTexts(steps ?? []), [steps]);

	/** Another recording may be open by the time an answer comes. */
	const update = useCallback(
		(change: (take: Take) => Partial<Take>) =>
			setTake((now) => (now?.videoPath === videoPath ? { ...now, ...change(now) } : now)),
		[videoPath],
	);

	/** Gives false when it couldn't be saved. */
	const change = useCallback(
		async (change: TakeStepsChange): Promise<boolean> => {
			if (!api || !videoPath) return false;
			if (!Object.keys(change).length) return true;
			const others = ({ changes }: Take) => changes.filter((other) => other !== change);
			update(({ changes }) => ({ changes: [...changes, change] }));
			try {
				const saved = await api.change(videoPath, change);
				update((now) => ({ saved, changes: others(now) }));
				return true;
			} catch (error) {
				update((now) => ({ changes: others(now) }));
				toast.error(translate("steps.notSaved", "That change couldn't be saved"), {
					description: messageOf(error),
				});
				return false;
			}
		},
		[api, videoPath, update],
	);

	const isUnread = file !== null && areUnread(file);
	const known = useLatestCallback(() => file);
	/** The steps with the names of what they were on. */
	const read = useCallback(async (): Promise<AgentStepsFile | null> => {
		if (!api || !videoPath || !isUnread) return known();
		if (underWay.current?.videoPath === videoPath) return underWay.current.done;
		setReading(videoPath);
		const done = api
			.read(videoPath)
			.then((saved) => {
				if (saved) update(() => ({ saved }));
				return saved ?? known();
			})
			.catch((error) => {
				// The steps are of use without names, too.
				console.warn("Could not read what the steps were on:", error);
				return known();
			})
			.finally(() => {
				if (underWay.current?.videoPath === videoPath) underWay.current = null;
				setReading((now) => (now === videoPath ? null : now));
			});
		underWay.current = { videoPath, done };
		return done;
	}, [api, videoPath, isUnread, known, update]);

	const still = file?.still;
	/** When nothing moved and nothing was heard. Empty when that can't be told. */
	const findStill = useCallback(async (): Promise<StillParts> => {
		if (still || !api || !videoPath) return still ?? [];
		const found = await api.still(videoPath).catch((error) => {
			console.warn("Could not look for waiting time:", error);
			return [];
		});
		update(({ saved }) => ({ saved: { ...saved, still: found } }));
		return found;
	}, [api, videoPath, still, update]);

	/** How the take looked at a moment, as a data URL. */
	const picture = useCallback(
		async (ms: number, width = 960): Promise<string> => {
			if (!api || !videoPath) throw new Error("No recording is open.");
			const key = `${Math.round(ms)} ${width}`;
			const { current: known } = pictures;
			const image = known.get(key) ?? api.picture(videoPath, ms, width);
			known.set(key, image);
			for (const oldest of known.keys()) {
				if (known.size <= MOST_PICTURES) break;
				known.delete(oldest);
			}
			return image.catch((error) => {
				known.delete(key);
				throw error;
			});
		},
		[api, videoPath],
	);

	/** What is written at a place in that picture. */
	const label = useCallback(
		async (ms: number, at: AgentStepPoint): Promise<StepTarget> =>
			api && videoPath ? api.label(videoPath, ms, at) : {},
		[api, videoPath],
	);

	return useMemo(
		() => ({
			file,
			typed,
			/** Whether it is known if there are steps. */
			isLoaded: !api || loadedFor === videoPath,
			/** The names of what was clicked are being read from the video. */
			isReading: reading !== null && reading === videoPath,
			read,
			findStill,
			change,
			picture,
			label,
		}),
		[api, file, typed, loadedFor, reading, videoPath, read, findStill, change, picture, label],
	);
}

export type TakeSteps = ReturnType<typeof useTakeSteps>;
