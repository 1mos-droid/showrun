import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { translate } from "@/i18n/runtime";
import {
	type AgentStepPoint,
	type AgentStepsFile,
	lacksTarget,
	type StepTarget,
} from "@/shared/agentSteps";
import { applyStepsChange, type TakeStepsChange } from "@/shared/takeSteps";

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
	const [reading, setReading] = useState<string | null>(null);
	/** The same, for a second look at the list while it still reads. */
	const underWay = useRef<string | null>(null);
	const pictures = useRef(new Map<string, Promise<string>>());

	useEffect(() => {
		if (!api || !videoPath) return;
		let isCurrent = true;
		api.load(videoPath).then(
			(saved) => {
				if (isCurrent) setTake(saved && { videoPath, saved, changes: [] });
			},
			(error) => console.warn("Could not load the steps of this recording:", error),
		);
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

	/** Another recording may be open by the time an answer comes. */
	const update = useCallback(
		(change: (take: Take) => Partial<Take>) =>
			setTake((now) => (now?.videoPath === videoPath ? { ...now, ...change(now) } : now)),
		[videoPath],
	);

	const change = useCallback(
		async (change: TakeStepsChange) => {
			if (!api || !videoPath || !Object.keys(change).length) return;
			const others = ({ changes }: Take) => changes.filter((other) => other !== change);
			update(({ changes }) => ({ changes: [...changes, change] }));
			try {
				const saved = await api.change(videoPath, change);
				update((now) => ({ saved, changes: others(now) }));
			} catch (error) {
				update((now) => ({ changes: others(now) }));
				toast.error(translate("steps.notSaved", "That change couldn't be saved"), {
					description: messageOf(error),
				});
			}
		},
		[api, videoPath, update],
	);

	const isUnread = file !== null && !file.labelsRead && file.steps.some(lacksTarget);
	const read = useCallback(async () => {
		if (!api || !videoPath || !isUnread || underWay.current === videoPath) return;
		underWay.current = videoPath;
		setReading(videoPath);
		try {
			const saved = await api.read(videoPath);
			if (saved) update(() => ({ saved }));
		} catch (error) {
			// The steps are of use without names, too.
			console.warn("Could not read what the steps were on:", error);
		} finally {
			if (underWay.current === videoPath) underWay.current = null;
			setReading((now) => (now === videoPath ? null : now));
		}
	}, [api, videoPath, isUnread, update]);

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
			/** The names of what was clicked are being read from the video. */
			isReading: reading !== null && reading === videoPath,
			read,
			change,
			picture,
			label,
		}),
		[file, reading, videoPath, read, change, picture, label],
	);
}

export type TakeSteps = ReturnType<typeof useTakeSteps>;
