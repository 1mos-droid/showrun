import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getDefaultBorderRadiusPercent } from "../../../src/components/video-editor/projectPersistenceUtils";
import {
	reshootProject,
	type Sounds,
	type Take,
} from "../../../src/components/video-editor/reshoot/reshootProject";
import {
	type AudioRegion,
	getDefaultPaddingForCaptureSource,
} from "../../../src/components/video-editor/types";
import type { AgentStepsFile } from "../../../src/shared/agentSteps";
import {
	EXTENDED_PROJECT_VERSION,
	isLoadableProjectData,
} from "../../../src/shared/projectVersion";
import type { ReshootReport } from "../../../src/shared/reshootReport";
import { splitTakeName } from "../../../src/shared/takeName";
import { createProject } from "../../ipc/project/createUntitledProject";
import { resolveRecordingSession } from "../../ipc/project/session";
import { normalizeVideoSourcePath } from "../../ipc/utils";
import { findPhrases, isVoice, leaveOut, readLevels } from "./stillParts";
import {
	changeTakeSteps,
	probeTake,
	readTakeStill,
	readTakeTargets,
	takeSounds,
} from "./takeSteps";

// The project for a demo that was shot again: the edits of the last take, on
// the new recording. The old project is only read.

/** As a browser names it. */
const PLATFORM = process.platform === "darwin" ? "MacIntel" : process.platform;

/** "Demo", "Demo (take 2)", "Demo (take 3)", and so on until one is free. */
export function nextTakeName(name: string, attempt: number): string {
	const { demo, take } = splitTakeName(name);
	// File names can't be endless.
	const base = demo.slice(0, 180).trim() || "Demo";
	return `${base} (take ${take + 1 + attempt})`;
}

/** What is to be known about a take before edits can move to it or from it. */
async function readTake(videoPath: string, file: AgentStepsFile | null, durationMs: number) {
	if (!file?.steps.length)
		throw new Error(
			`There are no steps for ${path.basename(videoPath)}, so its edits can't move.`,
		);
	return {
		steps: file.steps,
		durationMs,
		...(file.clicksOnly ? { clicksOnly: true } : {}),
	} satisfies Take;
}

/** Whether the system's own pointer was recorded, so that Showrun's would be a second one. */
async function hasPointerInPicture(videoPath: string) {
	return Boolean((await resolveRecordingSession(videoPath))?.hideOverlayCursorByDefault);
}

/** Listens to the sounds in a project and the voice of the old take. */
async function listen(
	regions: readonly AudioRegion[],
	oldVideo: string,
	newVideo: string,
): Promise<Sounds> {
	const [old, now] = await Promise.all([probeTake(oldVideo), probeTake(newVideo)]);
	const reading = { ffmpeg: old.ffmpeg };
	/** A file that is gone or broken stays as it is, and only its place moves. */
	const hear = async (file: string) => {
		try {
			const levels = await readLevels(reading, file);
			return { phrases: findPhrases(levels), endMs: levels.length * 20 };
		} catch {
			return null;
		}
	};
	const files = [...new Set(regions.map(({ audioPath }) => audioPath).filter(Boolean))];
	const heard = new Map(
		await Promise.all(
			files.map(
				async (file) => [file, await hear(normalizeVideoSourcePath(file) ?? file)] as const,
			),
		),
	);
	const speech: [string, AudioRegion][] = [];
	const fileMs = new Map<string, number>();
	for (const region of regions) {
		const sound = heard.get(region.audioPath);
		if (!sound) continue;
		fileMs.set(region.id, sound.endMs);
		if (isVoice(sound.phrases)) speech.push([region.id, region]);
	}

	const sounds = await takeSounds(oldVideo, old.hasAudio);
	const microphone = sounds.find((sound) => sound.isVoice);
	const spoken = microphone && (await hear(microphone.path));
	const embedded = old.hasAudio && !now.hasAudio && !microphone ? await hear(oldVideo) : null;
	return {
		fileMs,
		speech: new Map(
			speech.map(([id, { audioPath }]) => [id, heard.get(audioPath)?.phrases ?? []]),
		),
		...(microphone && spoken?.phrases.length
			? {
					voice: {
						audioPath: microphone.path,
						delayMs: microphone.delayMs,
						speech: spoken.phrases,
					},
				}
			: {}),
		...(embedded?.phrases.length ? { lost: true } : {}),
	};
}

export type NextTake = {
	/** The project whose edits are taken over, as it was saved. */
	project: unknown;
	/** What it is called, and where the new one goes. */
	name: string;
	directory: string;
	/** The new recording. */
	videoPath: string;
	onProgress?: (done: number) => void;
};

/** The project of a first take, in the look that new recordings have. */
export async function createFirstProject({
	name,
	directory,
	videoPath,
	onProgress,
}: Omit<NextTake, "project">): Promise<{ projectPath: string; report: ReshootReport }> {
	const [{ durationMs }, hasPointer, file] = await Promise.all([
		probeTake(videoPath),
		hasPointerInPicture(videoPath),
		readTakeTargets(videoPath, (done, total) => onProgress?.(total > 0 ? done / total : 1)),
	]);
	const clip = { id: "clip-1", startMs: 0, endMs: Math.round(durationMs), speed: 1 };
	const kind = file?.target?.kind === "window" ? "window" : "screen";
	const projectPath = await createProject(
		directory,
		JSON.stringify(
			{
				version: 2,
				projectId: randomUUID(),
				videoPath,
				editor: {
					showCursor: !hasPointer,
					// As the editor shows a new recording: a window lies on the wallpaper.
					padding: getDefaultPaddingForCaptureSource(kind),
					borderRadius: getDefaultBorderRadiusPercent(PLATFORM, kind),
					clipRegions: [clip],
					autoFullTrackClipId: clip.id,
					autoFullTrackClipEndMs: clip.endMs,
				},
			},
			null,
			2,
		),
		(attempt) => (attempt ? nextTakeName(name, attempt - 1) : name.slice(0, 180)),
	);
	// No edits were there to move.
	return {
		projectPath,
		report: { notes: [], lengthMs: { before: durationMs, after: durationMs } },
	};
}

/** Builds the project for a new take. The new recording needs its steps file already. */
export async function createNextTake({
	project,
	name,
	directory,
	videoPath,
	onProgress,
}: NextTake): Promise<{ projectPath: string; report: ReshootReport }> {
	if (!isLoadableProjectData(project))
		throw new Error("The project of the last take is damaged.");
	const oldVideo = normalizeVideoSourcePath(project.videoPath) ?? project.videoPath;
	await Promise.all([fs.access(oldVideo), fs.access(videoPath)]);
	const editor = project.editor as Parameters<typeof reshootProject>[0];
	const progress = [0, 0, 0];
	const report = (part: number) => (done: number, total: number) => {
		progress[part] = total > 0 ? done / total : 1;
		onProgress?.(progress.reduce((sum, share) => sum + share, 0) / progress.length);
	};
	const [oldFile, newFile, still, sounds, oldLength, newLength] = await Promise.all([
		readTakeTargets(oldVideo, report(0)),
		readTakeTargets(videoPath, report(1)),
		readTakeStill(videoPath, report(2)),
		listen(editor.audioRegions ?? [], oldVideo, videoPath),
		probeTake(oldVideo),
		probeTake(videoPath),
	]);
	const from = await readTake(oldVideo, oldFile, oldLength.durationMs);
	const to = await readTake(videoPath, newFile, newLength.durationMs);
	const quiet = leaveOut(
		still,
		to.steps.filter(({ action }) => action !== "chapter" && action !== "wait"),
	);
	const result = reshootProject(editor, from, { ...to, quiet }, sounds);
	const [wasInPicture, isInPicture] = await Promise.all(
		[oldVideo, videoPath].map(hasPointerInPicture),
	);
	if (wasInPicture !== isInPicture) result.editor.showCursor = !isInPicture;

	const projectPath = await createProject(
		directory,
		JSON.stringify(
			{
				// Clips can have an exact end now, and no blur follows anything any more.
				// Version 1 counts its round corners in another unit.
				version: project.version === 1 ? 1 : EXTENDED_PROJECT_VERSION,
				projectId: randomUUID(),
				videoPath,
				editor: result.editor,
			},
			null,
			2,
		),
		(attempt) => nextTakeName(name, attempt),
	);
	const reshot = { from: name, ...result.report };
	await changeTakeSteps(videoPath, (file) => ({ ...file, reshot }));
	return { projectPath, report: reshot };
}
