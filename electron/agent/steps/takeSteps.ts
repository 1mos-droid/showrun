import fs from "node:fs/promises";
import path from "node:path";
import {
	AGENT_STEPS_VERSION,
	type AgentStep,
	type AgentStepsFile,
	type PlannedStep,
} from "../../../src/shared/agentSteps";
import { normalizeCursorTelemetrySamples } from "../../ipc/cursor/telemetry";
import { getFfmpegBinaryPath } from "../../ipc/ffmpeg/binary";
import type { CursorTelemetryPoint } from "../../ipc/types";
import { getTelemetryPathForVideo } from "../../ipc/utils";
import { runTesseract } from "../screenText";
import { readStepsFile, writeStepsFile } from "./stepsFile";
import { addPressTimes, stepsFromCursor } from "./stepsFromCursor";
import { findStepTargets, lacksTarget, type StepTarget } from "./stepTargets";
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
	return steps.length ? { version: AGENT_STEPS_VERSION, steps } : null;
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

/** Takes whose video is being read, for everyone who asks meanwhile. */
const reading = new Map<
	string,
	{ result: Promise<AgentStepsFile | null>; listeners: Set<Progress> }
>();

/**
 * A take's steps with what each was on, looked up in its video the first time.
 * That reads the whole video once, so it waits until someone looks at the steps
 * or shoots the take again.
 */
export function readTakeTargets(
	videoPath: string,
	onProgress?: Progress,
): Promise<AgentStepsFile | null> {
	const key = path.resolve(videoPath);
	const current = reading.get(key);
	if (current) {
		if (onProgress) current.listeners.add(onProgress);
		return current.result;
	}
	const listeners = new Set(onProgress ? [onProgress] : []);
	const result = findTargets(videoPath, (done, total) => {
		for (const listener of listeners) listener(done, total);
	}).finally(() => reading.delete(key));
	reading.set(key, { result, listeners });
	return result;
}

async function findTargets(videoPath: string, onProgress: Progress) {
	const file = await loadTakeSteps(videoPath);
	if (!file || file.labelsRead || !file.steps.some(lacksTarget)) return file;
	const ffmpeg = await getFfmpegBinaryPath();
	const targets = await findStepTargets(file.steps, {
		pictures: (timesMs) => readPictures(ffmpeg, videoPath, timesMs),
		ocr: runTesseract,
		recordedWidth: file.target?.size?.width,
		onProgress,
	});
	const before = new Map(file.steps.map((step) => [step.id, step]));
	const name = <T extends AgentStep | PlannedStep>(step: T) =>
		withTarget(step, before.get(step.id), targets.get(step.id));
	return changeTakeSteps(videoPath, (now) => ({
		...now,
		steps: now.steps.map(name),
		...(now.next ? { next: now.next.map(name) } : {}),
		labelsRead: true,
	}));
}

/** Adds what a step was on, unless it was changed while the video was being read. */
function withTarget<T extends AgentStep | PlannedStep>(
	step: T,
	before: AgentStep | undefined,
	target: StepTarget | undefined,
): T {
	const changed =
		step.label || step.near || step.at?.cx !== before?.at?.cx || step.at?.cy !== before?.at?.cy;
	return target && !changed ? { ...step, ...target } : step;
}
