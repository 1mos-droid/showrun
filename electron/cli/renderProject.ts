import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { BrowserWindow } from "electron";
import { isLoadableProjectData } from "../../src/shared/projectVersion";
import { readProjectFileWithRecovery } from "../ipc/project/atomicSave";
import { applyRelinkedProjectMedia, resolveProjectMediaSources } from "../ipc/project/projectMedia";
import { parseJsonWithByteOrderMark } from "../ipc/utils";
import { askRenderer } from "../rendererRequests";
import type { Output } from "../script/outputs";
import { checkNeededFiles } from "./neededFiles";
import type { Terminal } from "./terminal";

// Makes files from a project, in an editor that nobody sees. It asks the editor
// for the same exports as agents do.

export type EditorParts = {
	find(): BrowserWindow | null;
	/** Opens a project in a new editor, without showing it. */
	open(projectPath: string): void;
	/** Whether everything is on the disk. */
	isSaved(): boolean;
};

type State = {
	name?: string;
	ready: boolean;
	busy: boolean;
	revision: string;
	steps: number;
	chapters: number;
};
type Job = {
	jobId: string;
	state: "running" | "completed" | "cancelled" | "failed";
	percentage?: number;
	message?: string;
};

/** A large project on a slow computer takes a while. */
const OPEN_MS = 120_000;
/** Drawing keeps the editor so busy that it answers late. */
const ANSWER_MS = 120_000;
const SAVE_MS = 15_000;

/** The project file, or why these files can't be made from it. */
export async function checkProject(file: string, outputs: Output[]): Promise<string> {
	const projectPath = await fs.realpath(file).catch(() => {
		throw new Error(`There is no project ${file}.`);
	});
	const { project } = await readProjectFileWithRecovery(projectPath, (contents) =>
		parseJsonWithByteOrderMark<unknown>(contents),
	).catch(() => ({ project: null }));
	if (!isLoadableProjectData(project)) throw new Error(`${file} isn't a Showrun project.`);
	const media = await resolveProjectMediaSources(project, projectPath);
	if (!media.success)
		throw new Error(
			`The recording of this project is gone: ${path.basename(project.videoPath)}`,
		);
	applyRelinkedProjectMedia(project, media);
	await checkNeededFiles(project, outputs);
	return projectPath;
}

export function createProjectEditor(projectPath: string, parts: EditorParts) {
	const root = path.dirname(projectPath);
	let isOpen = false;

	async function ask<T>(request: object, timeoutMs = ANSWER_MS): Promise<T> {
		const window = parts.find();
		if (!window || window.isDestroyed()) {
			if (isOpen) throw new Error("The editor was closed.");
			parts.open(projectPath);
			throw new Error("The editor is still opening.");
		}
		isOpen = true;
		return askRenderer<T>(window.webContents, { root, ...request }, timeoutMs);
	}

	/** Waits until the project is open and nothing else happens to it. */
	async function settled(): Promise<State> {
		const deadline = Date.now() + OPEN_MS;
		for (;;) {
			// It doesn't answer before it has loaded, and says no before the project is open.
			const state = await ask<State>({ kind: "inspect" }, 3000).catch(() => null);
			if (state?.name === path.basename(projectPath) && state.ready && !state.busy)
				return state;
			if (Date.now() > deadline)
				throw new Error("The project didn't open. Open it in Showrun to see why.");
			await sleep(250);
		}
	}

	return {
		settled,
		/** Changes the project the way an agent would. */
		async edit(edit: object): Promise<void> {
			const { revision } = await settled();
			await ask({ kind: "edit", revision, edit }, 300_000);
		},
		async saved(): Promise<void> {
			const deadline = Date.now() + SAVE_MS;
			while (!parts.isSaved() && Date.now() < deadline) await sleep(100);
		},
		async export(output: Output, onProgress: (share: number) => void): Promise<void> {
			const { revision, steps, chapters } = await settled();
			if (output.kind === "guide" && !steps)
				throw new Error(
					"This recording has no steps, so there is nothing to write a guide about.",
				);
			if (output.kind === "chapters" && !chapters)
				throw new Error("This video has no chapters, so there are no GIFs of them.");
			let job = await ask<Job>({
				kind: "export",
				revision,
				outputPath: output.file,
				...requestFor(output),
			});
			while (job.state === "running") {
				await sleep(400);
				job = await ask<Job>({ kind: "status", jobId: job.jobId });
				onProgress((job.percentage ?? 0) / 100);
			}
			if (job.state !== "completed")
				throw new Error(job.message ?? "The export was stopped.");
		},
	};
}

export type ProjectEditor = ReturnType<typeof createProjectEditor>;

function requestFor(output: Output): object {
	switch (output.kind) {
		case "video":
			return {
				format: "mp4",
				resolution: output.size,
				fps: output.fps,
				quality: "balanced",
			};
		case "guide":
			return { format: "guide", title: output.title };
		default: {
			const { size, fps, loop, kind } = output;
			const perChapter = kind === "chapters";
			// Making it small would shrink the picture until nobody can read it.
			return { format: "gif", size, fps, loop, optimize: false, perChapter };
		}
	}
}

/** What was made, as someone would look for it from where they are. */
async function describeFile({ file, kind }: Output): Promise<string> {
	const relative = path.relative(process.cwd(), file);
	const shown = relative && !relative.startsWith("..") ? relative : file;
	if (kind === "guide" || kind === "chapters") {
		const names = await fs.readdir(file);
		const count = names.filter((name) => name.endsWith(".gif")).length;
		return kind === "guide" ? `${shown}${path.sep}` : `${shown}${path.sep} (${count} GIFs)`;
	}
	const { size } = await fs.stat(file);
	return `${shown} (${size < 1e6 ? `${Math.ceil(size / 1e3)} KB` : `${(size / 1e6).toFixed(1)} MB`})`;
}

/** Makes every file, one after the other. Their paths are absolute. */
export async function makeFiles(
	editor: ProjectEditor,
	outputs: readonly Output[],
	terminal: Terminal,
): Promise<void> {
	for (const output of outputs) {
		const name = path.basename(output.file);
		const text = output.kind === "guide" ? `Writing ${name}` : `Rendering ${name}`;
		terminal.progress(text);
		try {
			await editor.export(output, (share) => terminal.progress(text, share));
		} catch (error) {
			throw new Error(`${name}: ${(error as Error).message}`);
		}
		terminal.say(`Made ${await describeFile(output)}`);
	}
}
