import fs from "node:fs/promises";
import path from "node:path";
import {
	AGENT_STEPS_VERSION,
	type AgentStep,
	type AgentStepPoint,
	type AgentStepsFile,
	areUnread,
	type PlannedStep,
	type StepTarget,
} from "../../../src/shared/agentSteps";
import { normalizeCursorTelemetrySamples } from "../../ipc/cursor/telemetry";
import { getFfmpegBinaryPath } from "../../ipc/ffmpeg/binary";
import { probeNativeVideoMetadata } from "../../ipc/ffmpeg/metadata";
import {
	getCompanionAudioStartDelayMs,
	getUsableCompanionAudioCandidates,
} from "../../ipc/recording/diagnostics";
import type { CursorTelemetryPoint } from "../../ipc/types";
import { getTelemetryPathForVideo } from "../../ipc/utils";
import { runTesseract } from "../screenText";
import { readStepsFile, writeStepsFile } from "./stepsFile";
import { addPressTimes, stepsFromCursor } from "./stepsFromCursor";
import { findStepTargets } from "./stepTargets";
import {
	findPhrases,
	findPointerMoves,
	findStillPicture,
	leaveOut,
	readLevels,
} from "./stillParts";
import { readPictures } from "./videoPictures";

// The steps of a finished take: loading, changing, and naming what each was on.

/** The pointer and its clicks, saved with a take. Empty for a video without them. */
export async function readTakeCursor(videoPath: string): Promise<CursorTelemetryPoint[]> {
	try {
		const saved = await fs.readFile(getTelemetryPathForVideo(videoPath), "utf8");
		return normalizeCursorTelemetrySamples(JSON.parse(saved));
	} catch {
		return [];
	}
}

/**
 * A take's steps: what was logged, or for a take from before Showrun saved
 * them, what its clicks show. Null when there is nothing to go by.
 */
export async function loadTakeSteps(videoPath: string): Promise<AgentStepsFile | null> {
	const file = await readStepsFile(videoPath);
	if (file && !file.steps.some(lacksPress)) return file;
	const cursor = await readTakeCursor(videoPath);
	if (file) return { ...file, steps: addPressTimes(file.steps, cursor) };
	const steps = stepsFromCursor(cursor);
	return steps.length ? { version: AGENT_STEPS_VERSION, steps, clicksOnly: true } : null;
}

const lacksPress = ({ action, pressMs }: AgentStep) =>
	pressMs === undefined && (action === "click" || action === "drag");

/** The last change to each take, so that two at once don't undo each other. */
const changes = new Map<string, Promise<unknown>>();

/** Changes a take's steps. `change` gets them as they are now, and returns what to save. */
export function changeTakeSteps(
	videoPath: string,
	change: (file: AgentStepsFile) => AgentStepsFile,
): Promise<AgentStepsFile> {
	const key = path.resolve(videoPath);
	const next = (changes.get(key) ?? Promise.resolve()).then(async () => {
		const now = await loadTakeSteps(videoPath);
		const file = change(now ?? { version: AGENT_STEPS_VERSION, steps: [] });
		await writeStepsFile(videoPath, file);
		return file;
	});
	const settled = next
		.catch(() => undefined)
		.then(() => {
			if (changes.get(key) === settled) changes.delete(key);
		});
	changes.set(key, settled);
	return next;
}

type Progress = (done: number, total: number) => void;

/** Reads each video once at a time, for everyone who asks meanwhile. */
function onePerVideo<T>(read: (videoPath: string, onProgress: Progress) => Promise<T>) {
	const reading = new Map<string, { result: Promise<T>; listeners: Set<Progress> }>();
	return (videoPath: string, onProgress?: Progress): Promise<T> => {
		const key = path.resolve(videoPath);
		const current = reading.get(key);
		if (current) {
			if (onProgress) current.listeners.add(onProgress);
			return current.result;
		}
		const listeners = new Set(onProgress ? [onProgress] : []);
		const result = read(videoPath, (done, total) => {
			for (const listener of listeners) listener(done, total);
		}).finally(() => reading.delete(key));
		reading.set(key, { result, listeners });
		return result;
	};
}

/**
 * A take's steps with what each was on, looked up in its video the first time.
 * That reads the whole video once, so it waits until someone looks at the steps
 * or shoots the take again.
 */
export const readTakeTargets = onePerVideo(findTargets);

/** When nothing moved and nothing was heard in a take, looked up in its video the first time. */
export const readTakeStill = onePerVideo(async (videoPath, onProgress) => {
	const file = await loadTakeSteps(videoPath);
	if (file?.still) return file.still;
	const still = await findStill(videoPath, (done) => onProgress(done, 1));
	// Without any steps there is no file to keep it in.
	if (file) await changeTakeSteps(videoPath, (now) => ({ ...now, still }));
	return still;
});

/** The sounds of a take, each a file with the time it starts at. */
export async function takeSounds(videoPath: string, hasAudio: boolean) {
	const candidates = await getUsableCompanionAudioCandidates(videoPath);
	const paths = [...new Set(candidates.flatMap(({ usablePaths }) => usablePaths))];
	const companions = await Promise.all(
		paths.map(async (file) => ({
			path: file,
			delayMs: (await getCompanionAudioStartDelayMs(file)) ?? 0,
			isVoice: candidates.some(({ micPath }) => micPath === file),
		})),
	);
	return [...(hasAudio ? [{ path: videoPath, delayMs: 0, isVoice: false }] : []), ...companions];
}

/** How long and how large a take is, and whether its video has sound. */
export async function probeTake(videoPath: string, signal?: AbortSignal) {
	const ffmpeg = await getFfmpegBinaryPath();
	const { duration, hasAudio, width, height } = await probeNativeVideoMetadata(
		ffmpeg,
		videoPath,
		signal,
	);
	return { ffmpeg, durationMs: duration * 1000, hasAudio, width, height };
}

async function findStill(videoPath: string, onProgress: (done: number) => void) {
	const { ffmpeg, durationMs, hasAudio } = await probeTake(videoPath);
	const sounds = await takeSounds(videoPath, hasAudio);
	const stop = new AbortController();
	const reading = { ffmpeg, signal: stop.signal };
	try {
		const [picture, cursor, ...phrases] = await Promise.all([
			findStillPicture(reading, videoPath, durationMs, onProgress),
			readTakeCursor(videoPath),
			...sounds.map(async ({ path: file, delayMs }) =>
				findPhrases(await readLevels(reading, file)).map(({ startMs, endMs }) => ({
					startMs: startMs + delayMs,
					endMs: endMs + delayMs,
				})),
			),
		]);
		return leaveOut(picture, [...findPointerMoves(cursor), ...phrases.flat()]);
	} finally {
		// When one of them fails, the others needn't go on.
		stop.abort();
	}
}

async function findTargets(videoPath: string, onProgress: Progress) {
	const file = await loadTakeSteps(videoPath);
	if (!file || !areUnread(file)) return file;
	const ffmpeg = await getFfmpegBinaryPath();
	const targets = await findStepTargets(file.steps, {
		pictures: (timesMs) => readPictures(ffmpeg, videoPath, timesMs),
		ocr: runTesseract,
		recordedWidth: file.target?.size?.width,
		onProgress,
	});
	const before = new Map(file.steps.map((step) => [step.id, step]));
	const name = <T extends AgentStep | PlannedStep>(step: T) => {
		const { typedAt: _, ...target } = targets.get(step.id) ?? {};
		return withTarget(step, before.get(step.id), target);
	};
	return changeTakeSteps(videoPath, (now) => ({
		...now,
		steps: now.steps.map((step) => {
			const typedAt = targets.get(step.id)?.typedAt;
			return { ...name(step), ...(typedAt ? { typedAt } : {}) };
		}),
		...(now.next ? { next: now.next.map(name) } : {}),
		labelsRead: true,
	}));
}

/** What is written at a place in a take's video. Nothing for an icon with no text near it. */
export async function readLabelAt(
	videoPath: string,
	ms: number,
	at: AgentStepPoint,
): Promise<StepTarget> {
	const [ffmpeg, file] = await Promise.all([getFfmpegBinaryPath(), loadTakeSteps(videoPath)]);
	const place: AgentStep = { id: "place", action: "click", startMs: ms, endMs: ms, at };
	const targets = await findStepTargets([place], {
		pictures: (timesMs) => readPictures(ffmpeg, videoPath, timesMs),
		ocr: runTesseract,
		recordedWidth: file?.target?.size?.width,
	});
	return targets.get(place.id) ?? {};
}

/** Adds what a step was on, unless it was changed while the video was being read. */
function withTarget<T extends AgentStep | PlannedStep>(
	step: T,
	before: AgentStep | undefined,
	target: StepTarget,
): T {
	const changed =
		step.label || step.near || step.at?.cx !== before?.at?.cx || step.at?.cy !== before?.at?.cy;
	return changed ? step : { ...step, ...target };
}
