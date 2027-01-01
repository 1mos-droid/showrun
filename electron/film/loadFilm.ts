import fs from "node:fs/promises";
import path from "node:path";
import { areUnread } from "../../src/shared/agentSteps";
import { isLoadableProjectData } from "../../src/shared/projectVersion";
import { loadTakeSteps, readTakeTargets } from "../agent/steps/takeSteps";
import { getFfmpegBinaryPath } from "../ipc/ffmpeg/binary";
import { probeNativeVideoMetadata } from "../ipc/ffmpeg/metadata";
import { readProjectFileWithRecovery } from "../ipc/project/atomicSave";
import { applyRelinkedProjectMedia, resolveProjectMediaSources } from "../ipc/project/projectMedia";
import { parseJsonWithByteOrderMark } from "../ipc/utils";
import { ScriptError } from "../script/scriptValues";
import { draftFilm } from "./draftFilm";
import { type FilmFile, readFilmFile } from "./filmFile";
import { type Demo, type FilmSize, type PlannedFilm, planFilm } from "./planFilm";

// Reads a film from the disk, with the demos that it shows.

type Editor = {
	cropRegion?: { x?: number; y?: number; width?: number; height?: number };
	annotationRegions?: { type?: string }[];
};

const share = (value: unknown, usual: number) =>
	typeof value === "number" && value >= 0 && value <= 1 ? value : usual;

function cropOf({ cropRegion }: Editor): Demo["crop"] {
	const [x, y] = [share(cropRegion?.x, 0), share(cropRegion?.y, 0)];
	return {
		x,
		y,
		width: Math.min(1 - x, share(cropRegion?.width, 1) || 1),
		height: Math.min(1 - y, share(cropRegion?.height, 1) || 1),
	};
}

/** Reads a project, and what is known about its recording. */
export async function loadDemo(projectPath: string, file: string): Promise<Demo> {
	const realPath = await fs.realpath(projectPath).catch(() => {
		throw new Error(`There is no project ${file}.`);
	});
	const { project } = await readProjectFileWithRecovery(realPath, (contents) =>
		parseJsonWithByteOrderMark<unknown>(contents),
	).catch(() => ({ project: null }));
	if (!isLoadableProjectData(project)) throw new Error(`${file} isn't a Showrun project.`);
	const media = await resolveProjectMediaSources(project, realPath);
	if (!media.success)
		throw new Error(`The recording of ${file} is gone: ${path.basename(project.videoPath)}`);
	applyRelinkedProjectMedia(project, media);
	const editor = project.editor as Editor;
	// A film shows the recording itself, so what someone blurred would be readable.
	if (editor.annotationRegions?.some(({ type }) => type === "blur"))
		throw new Error(
			`${file} blurs a part of its picture, and a film would show it. Record it again without what should stay hidden.`,
		);
	const { videoPath } = project;
	const known = await loadTakeSteps(videoPath);
	const steps = known && areUnread(known) ? await readTakeTargets(videoPath) : known;
	const { width, height, duration } = await probeNativeVideoMetadata(
		await getFfmpegBinaryPath(),
		videoPath,
	);
	const last = Math.max(0, ...(steps?.steps ?? []).map(({ endMs }) => endMs)) / 1000;
	return {
		file,
		videoPath,
		// Some recordings don't say how long they are. Their last step does.
		seconds: duration > 0 ? duration : last + 0.5,
		width,
		height,
		crop: cropOf(editor),
		steps: steps?.steps ?? [],
	};
}

const PICTURES: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".svg": "image/svg+xml",
};
const LARGEST_ICON = 8 * 1024 * 1024;

async function loadIcon(iconPath: string, file: string): Promise<string> {
	const type = PICTURES[path.extname(file).toLowerCase()];
	if (!type)
		throw new Error(`${file} isn't a picture that a film can show. Use a PNG or an SVG.`);
	const bytes = await fs.readFile(iconPath).catch(() => {
		throw new Error(`There is no picture ${file}.`);
	});
	if (bytes.length > LARGEST_ICON) throw new Error(`${file} is too large for an icon.`);
	return `data:${type};base64,${bytes.toString("base64")}`;
}

export type LoadedFilm = PlannedFilm & {
	/** The music that someone brought. */
	song?: string;
};

/** Reads a film and plans it. Every problem names the file it is in. */
export async function loadFilm(file: string, size: FilmSize): Promise<LoadedFilm> {
	const filmPath = path.resolve(file);
	const name = path.basename(file);
	const beside = (one: string) => path.resolve(path.dirname(filmPath), one);
	const content = await fs.readFile(filmPath, "utf8").catch(() => {
		throw new Error(`There is no film ${file}.`);
	});
	const named = <T>(work: () => T): T => {
		try {
			return work();
		} catch (error) {
			if (error instanceof ScriptError) throw new Error(`${name}: ${error.message}`);
			throw error;
		}
	};
	const film: FilmFile = named(() => readFilmFile(content));
	const demoFiles = film.scenes.flatMap((scene) => ("demo" in scene ? [scene.demo] : []));
	const demos: Demo[] = [];
	for (const demo of new Set(demoFiles)) demos.push(await loadDemo(beside(demo), demo));
	const icons = new Map<string, string>();
	for (const scene of film.scenes)
		if (scene.do === "end" && scene.icon)
			icons.set(scene.icon, await loadIcon(beside(scene.icon), scene.icon));
	let song: string | undefined;
	if (typeof film.music === "object") {
		song = beside(film.music.file);
		const { file: songFile } = film.music;
		await fs.access(song).catch(() => {
			throw new Error(`There is no music ${songFile}.`);
		});
	}
	return { ...named(() => planFilm(film, demos, size, icons)), ...(song ? { song } : {}) };
}

/** Writes the first version of a film beside the demo that it shows. */
export async function saveDraft(project: string, film: string): Promise<void> {
	const [projectPath, filmPath] = [project, film].map((file) => path.resolve(file));
	const file = path.relative(path.dirname(filmPath), projectPath).split(path.sep).join("/");
	if (file.startsWith("..") || path.isAbsolute(file))
		throw new Error("Put the film into the folder of its demo, or into one above it.");
	const draft = draftFilm(await loadDemo(projectPath, file));
	// Someone may have worked on the one that is there.
	await fs.writeFile(filmPath, draft, { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "EEXIST")
			throw new Error(`${film} is there already. Choose another name.`);
		throw error;
	});
}
