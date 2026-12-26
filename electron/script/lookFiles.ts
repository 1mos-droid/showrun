import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { AgentStepsFile } from "../../src/shared/agentSteps";
import { writeStepsFile } from "../agent/steps/stepsFile";
import { probeTake, takeSounds } from "../agent/steps/takeSteps";
import { persistRecordingSessionManifest, resolveRecordingSession } from "../ipc/project/session";
import { getTelemetryPathForVideo, normalizeVideoSourcePath } from "../ipc/utils";

// The files a demo script needs beside it: the project with its edits, and a
// copy of the recording that they were made for. Showrun looks at that copy to
// find the same buttons again, so it can be a lot smaller.

const run = promisify(execFile);

type Editor = {
	webcam?: { enabled: boolean; sourcePath: string | null };
	audioTracks?: { sourcePath?: string }[];
	audioRegions?: { audioPath?: string }[];
	wallpaper?: string;
};
export type LookProject = {
	projectId?: string;
	videoPath: string;
	history?: unknown;
	editor: Editor;
};

const RECORDING = "recording";
/** Good enough to read a button on it. */
const SMALL = ["-c:v", "libx264", "-preset", "slow", "-crf", "26", "-pix_fmt", "yuv420p"];
const EVEN = "pad=ceil(iw/2)*2:ceil(ih/2)*2";

const isThere = (file: string) =>
	fs.access(file).then(
		() => true,
		() => false,
	);

/** Writes a file beside its place first, so that a half one never takes it. */
async function put(target: string, write: (part: string) => Promise<unknown>) {
	const { dir, name, ext } = path.parse(target);
	const part = path.join(dir, `.${name}.${randomUUID()}${ext}`);
	try {
		await write(part);
		await fs.rename(part, target);
	} catch (error) {
		await fs.rm(part, { force: true });
		throw error;
	}
}

/** Copies the recording, smaller if that works. Gives the name of the copy. */
async function copyRecording(videoPath: string, folder: string, signal?: AbortSignal) {
	const { ffmpeg, hasAudio } = await probeTake(videoPath, signal);
	const small = path.join(folder, `${RECORDING}.mp4`);
	const { size } = await fs.stat(videoPath);
	let isSmaller = false;
	await put(small, async (part) => {
		const sound = hasAudio ? ["-c:a", "aac", "-b:a", "96k"] : ["-an"];
		const args = ["-v", "error", "-nostdin", "-y", "-i", videoPath, "-map", "0:v:0"];
		if (hasAudio) args.push("-map", "0:a:0");
		// Every picture keeps its time, which the steps are written down in.
		args.push("-vf", EVEN, "-fps_mode", "passthrough", ...SMALL, "-g", "300", ...sound);
		await run(ffmpeg, [...args, "-movflags", "+faststart", part], { signal });
		isSmaller = (await fs.stat(part)).size < size;
	});
	if (isSmaller || videoPath === small) return path.basename(small);
	const same = path.join(folder, `${RECORDING}${path.extname(videoPath).toLowerCase()}`);
	if (same !== small) await fs.rm(small, { force: true });
	await put(same, (part) => fs.copyFile(videoPath, part));
	return path.basename(same);
}

/** The files of the copy that was here before. Its sound would be heard with the new one. */
async function removeOldRecording(folder: string, videoPath: string, copy: string) {
	if (path.dirname(videoPath) === folder) return;
	const own = new RegExp(
		`^${RECORDING}\\.(?:[a-z0-9]{2,4}(?:\\.(?:cursor|steps)\\.json)?|(?:system|mic)\\.[a-z0-9]+(?:\\.json)?|recordly-session\\.json)$`,
	);
	for (const name of await fs.readdir(folder))
		if (own.test(name) && path.join(folder, name) !== copy)
			await fs.rm(path.join(folder, name), { force: true });
}

/** A name that isn't taken yet, ignoring upper and lower case like some disks do. */
function freeName(file: string, taken: Set<string>) {
	const { name, ext } = path.parse(file);
	for (let number = 1; ; number++) {
		const free = number > 1 ? `${name} ${number}${ext}` : `${name}${ext}`;
		if (taken.has(free.toLowerCase())) continue;
		taken.add(free.toLowerCase());
		return free;
	}
}

/** The file of a wallpaper that doesn't come with Showrun. */
function wallpaperFile(wallpaper: string | undefined) {
	if (!wallpaper || /^\/wallpapers\/[^/\\]+$/.test(wallpaper)) return null;
	if (!path.isAbsolute(wallpaper) && !/^file:/i.test(wallpaper)) return null;
	return normalizeVideoSourcePath(wallpaper);
}

/**
 * Writes the project and what it needs. Nothing in it says where the person
 * keeps their files, and the webcam stays out, as nobody is filmed again.
 */
export async function writeLook(
	{ project, videoPath, file }: { project: LookProject; videoPath: string; file: AgentStepsFile },
	{ look, folder }: { look: string; folder: string },
	signal?: AbortSignal,
): Promise<void> {
	await fs.mkdir(folder, { recursive: true });
	const beside = (name: string) => `${path.basename(folder)}/${name}`;
	const name = await copyRecording(videoPath, folder, signal);
	const copy = path.join(folder, name);

	const taken = new Set([name.toLowerCase()]);
	const copies = new Map<string, string>();
	const copyFile = async (source: string, as = path.basename(source)) => {
		const known = copies.get(source);
		if (known) return known;
		const free = freeName(as, taken);
		await put(path.join(folder, free), (part) => fs.copyFile(source, part));
		copies.set(source, beside(free));
		return beside(free);
	};
	await removeOldRecording(folder, videoPath, copy);
	// The recorder's own sound files are found by their names.
	const base = videoPath.slice(0, -path.extname(videoPath).length);
	for (const sound of await takeSounds(videoPath, false)) {
		if (!sound.path.startsWith(base)) continue;
		await copyFile(sound.path, `${RECORDING}${sound.path.slice(base.length)}`);
		const details = `${sound.path}.json`;
		if (await isThere(details))
			await copyFile(details, `${RECORDING}${details.slice(base.length)}`);
	}

	const cursor = getTelemetryPathForVideo(videoPath);
	if (await isThere(cursor))
		await put(getTelemetryPathForVideo(copy), (part) => fs.copyFile(cursor, part));
	const { reshot: _, ...steps } = file;
	await writeStepsFile(copy, steps);
	const session = await resolveRecordingSession(videoPath);
	await persistRecordingSessionManifest({
		videoPath: copy,
		captureSourceKind: session?.captureSourceKind,
		hideOverlayCursorByDefault: session?.hideOverlayCursorByDefault,
		blurredAreas: session?.blurredAreas,
	});

	const { history: __, ...kept } = structuredClone(project);
	const { editor } = kept;
	if (editor.webcam) editor.webcam = { ...editor.webcam, enabled: false, sourcePath: null };
	const inFolder = async (saved: string | undefined) => {
		const source = normalizeVideoSourcePath(saved);
		// One that is gone can't be copied. Its name is enough to know what is missing.
		if (!source || !(await isThere(source))) return saved && path.win32.basename(saved);
		return copyFile(source);
	};
	for (const track of editor.audioTracks ?? [])
		track.sourcePath = await inFolder(track.sourcePath);
	for (const region of editor.audioRegions ?? [])
		region.audioPath = await inFolder(region.audioPath);
	const wallpaper = wallpaperFile(editor.wallpaper);
	if (wallpaper) editor.wallpaper = `./${await inFolder(wallpaper)}`;
	const saved = { ...kept, projectId: randomUUID(), videoPath: beside(name) };
	await put(look, (part) => fs.writeFile(part, `${JSON.stringify(saved, null, "\t")}\n`));
}
