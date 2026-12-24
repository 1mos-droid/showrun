import path from "node:path";
import { type Pace, paceOf } from "../../../src/components/video-editor/reshoot/pace";
import { editedClips } from "../../../src/components/video-editor/reshoot/reshootProject";
import {
	AGENT_STEPS_VERSION,
	type AgentStep,
	type AgentStepPoint,
	type AgentStepsFile,
	type AgentStepsTarget,
	type PlannedStep,
	planNextTake,
} from "../../../src/shared/agentSteps";
import { isLoadableProjectData } from "../../../src/shared/projectVersion";
import type { ShootPlan } from "../../../src/shared/shootAgain";
import { readProjectFileWithRecovery } from "../../ipc/project/atomicSave";
import {
	applyRelinkedProjectMedia,
	resolveProjectMediaSources,
} from "../../ipc/project/projectMedia";
import { parseJsonWithByteOrderMark } from "../../ipc/utils";
import type { ScriptStep } from "../../script/demoScript";
import { planFromScript } from "../../script/scriptPlan";
import { type OldTake, readOldTake, targetOf } from "./oldTake";
import { reactionTimes } from "./readiness";
import {
	loadTakeSteps,
	probeTake,
	readTakeCursor,
	readTakeStill,
	readTakeTargets,
} from "./takeSteps";
import { readColorPicture, readPictures } from "./videoPictures";

// Everything about the last take that is needed to shoot it again: its steps,
// what they looked like, and how fast the edited video goes.

export type LastTake = {
	projectPath: string;
	/** The project's name. */
	name: string;
	file: AgentStepsFile;
	/** What the next take does. */
	plan: PlannedStep[];
	/** The steps of a script, which are played instead of the take's own. */
	script?: readonly ScriptStep[];
} & (
	| { project: unknown; videoPath: string }
	/** Nothing was recorded yet, and the script is all there is. */
	| { project?: undefined; videoPath?: undefined }
);

/** One that was recorded. */
export type RecordedTake = LastTake & { videoPath: string };

export type Size = { width: number; height: number };

/** What the player needs to know. It takes a while to read. */
export type ReadTake = {
	plan: PlannedStep[];
	/** How large the recorded part of the desktop was, in points, if that was saved. */
	size?: Size;
	/** How large the video is, in pixels. Missing when there is none yet. */
	videoSize?: Size;
	/** How long the app was busy before each step. */
	reactions: Map<string, number>;
	pace: Pace;
	/** Where the pointer was when the take began. */
	start?: AgentStepPoint;
	/** What it showed, for a recording that was this large. */
	look(size: Size, onProgress?: (share: number) => void): Promise<OldTake>;
	/** What it showed right before a step, or at the start, as a data URL. Missing without a video. */
	picture?(step?: PlannedStep): Promise<string>;
};

/** Wide enough to read a button on it when it is shown larger. */
const PICTURE_WIDTH = 1600;

/** Whether a step does something, so that it is worth to be played. */
const isPlayed = ({ action }: PlannedStep) => action !== "chapter";

/**
 * Opens the last take of a project, to do the same again or what a script says.
 * Says what is wrong when it can't be shot again.
 */
export async function loadLastTake(
	projectPath: string,
	script?: readonly ScriptStep[],
): Promise<RecordedTake> {
	const { project } = await readProjectFileWithRecovery(projectPath, (contents) =>
		parseJsonWithByteOrderMark<unknown>(contents),
	);
	if (!isLoadableProjectData(project)) throw new Error("This project is damaged.");
	// Its files may have moved along with it, like in a copy of a repository.
	const media = await resolveProjectMediaSources(project, projectPath);
	if (!media.success)
		throw new Error(
			`The recording of this project is gone: ${path.basename(project.videoPath)}`,
		);
	applyRelinkedProjectMedia(project, media);
	const { videoPath } = media;
	const file = await loadTakeSteps(videoPath);
	const plan = file ? planOf(file, script) : [];
	if (!file || !plan.some(isPlayed))
		throw new Error(
			"Showrun doesn't know what was done in this recording, so it can't do it again.",
		);
	return {
		projectPath,
		name: path.basename(projectPath, path.extname(projectPath)),
		project,
		videoPath,
		file,
		plan,
		...(script ? { script } : {}),
	};
}

const planOf = (file: AgentStepsFile, script?: readonly ScriptStep[]) =>
	script ? planFromScript(script, planNextTake(file)) : planNextTake(file);

/** A demo that was only written down. */
export function firstTake(
	scriptPath: string,
	target: AgentStepsTarget,
	script: readonly ScriptStep[],
): LastTake {
	const plan = [...script];
	return {
		projectPath: scriptPath,
		name: path.basename(scriptPath, path.extname(scriptPath)),
		file: { version: AGENT_STEPS_VERSION, target, steps: [], next: plan },
		plan,
		script,
	};
}

/** The steps whose text was never saved, and the field each types in. */
export function privateTexts(plan: readonly PlannedStep[]): ShootPlan["privateTexts"] {
	const played = plan.filter(isPlayed);
	return played.flatMap((step, place) => {
		if (step.action !== "type" || !step.secret || step.text) return [];
		const before = played[place - 1];
		const field = step.label ?? step.note ?? (before?.action === "click" && before.label);
		return [{ id: step.id, index: place + 1, ...(field ? { field } : {}) }];
	});
}

/** Which of the steps that are played this is, counted from 1. */
export function placeInPlan(plan: readonly PlannedStep[], index: number) {
	return {
		index: plan.slice(0, index + 1).filter(isPlayed).length,
		count: plan.filter(isPlayed).length,
	};
}

/** Reads what is slow, so that it is there by the time someone presses the button. */
export async function warmUp({ videoPath }: RecordedTake): Promise<void> {
	await Promise.all([readTakeTargets(videoPath), readTakeStill(videoPath)]);
}

/** Nothing is known but what the script says: what each step is on, and when it waits. */
function readFirstTake({ file, plan }: LastTake): ReadTake {
	const { size } = file.target ?? {};
	return {
		plan,
		...(size ? { size } : {}),
		reactions: new Map(),
		pace: paceOf({ steps: [], durationMs: 0 }, plan),
		look: async (large) => ({
			steps: new Map(
				plan.flatMap((step) =>
					step.at || step.label
						? [[step.id, { target: targetOf(step, large) }] as const]
						: [],
				),
			),
			labels: async () => [],
		}),
	};
}

/** When a step did what it does, to show how it looked right before. */
const momentOf = ({ pressMs, startMs }: AgentStep) => (pressMs ?? startMs) - 20;

/** Reads what the player needs. The first time that means going through the whole video. */
export async function readLastTake(
	last: LastTake,
	onProgress: (share: number) => void,
	signal?: AbortSignal,
): Promise<ReadTake> {
	if (last.videoPath === undefined) return readFirstTake(last);
	const { videoPath, project, script } = last;
	const shares = [0, 0];
	const report = (part: number) => (done: number, total: number) => {
		shares[part] = total > 0 ? done / total : 1;
		onProgress((shares[0] + shares[1]) / 2);
	};
	const [file, still, probe, cursor] = await Promise.all([
		readTakeTargets(videoPath, report(0)),
		readTakeStill(videoPath, report(1)),
		probeTake(videoPath, signal),
		readTakeCursor(videoPath),
	]);
	if (!file) throw new Error("The steps of the last take are gone.");
	signal?.throwIfAborted();
	const { steps } = file;
	const { ffmpeg, durationMs, width, height } = probe;
	const { size } = file.target ?? {};
	const plan = planOf(file, script);
	const [first] = cursor;
	const { editor } = project as { editor: Parameters<typeof editedClips>[0] };
	return {
		plan,
		...(size ? { size } : {}),
		videoSize: { width, height },
		reactions: reactionTimes(steps, still),
		pace: paceOf({ steps, durationMs }, plan, editedClips(editor, durationMs)),
		...(first ? { start: { cx: first.cx, cy: first.cy } } : {}),
		look: (large, onShare) =>
			readOldTake({ steps, durationMs }, plan, {
				size: large,
				pictures: (timesMs) => readPictures(ffmpeg, videoPath, timesMs, signal),
				onProgress: (done, total) => onShare?.(done / total),
			}),
		async picture(step) {
			const old = step && steps.find(({ id }) => id === step.id);
			const ms = old ? momentOf(old) : 0;
			const image = await readColorPicture(ffmpeg, videoPath, ms, PICTURE_WIDTH);
			return `data:image/jpeg;base64,${image.toString("base64")}`;
		},
	};
}
