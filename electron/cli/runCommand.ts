import { existsSync } from "node:fs";
import path from "node:path";
import { app } from "electron";
import { isOver } from "../../src/shared/shootAgain";
import { loadFilm, saveDraft } from "../film/loadFilm";
import type { FilmSize } from "../film/planFilm";
import { makeFilm, pictureFilm } from "../film/renderFilm";
import { type ServeParts, serveHiddenScreen } from "../hiddenScreen/serve";
import { checkLive, type LiveCheckParts } from "../live/liveCheck";
import { type Command, HELP, readCommandLine, readProjectFile } from "./commandLine";
import { checkNeededFiles } from "./neededFiles";
import {
	checkProject,
	createProjectEditor,
	type EditorParts,
	makeFiles,
	type ProjectEditor,
} from "./renderProject";
import { loadScript, outputsOf, type ShootParts, shootScript } from "./shootScript";
import { createTerminal, type Terminal } from "./terminal";

// "showrun shoot demo.yaml" and the other commands, for terminals and for
// computers that build an app. The windows stay hidden, except those that a
// recording needs.

/** A command that needs the app to run. */
export type AppCommand = Extract<
	Command,
	{ do: "shoot" | "render" | "film" | "draftFilm" | "hiddenScreen" | "liveCheck" }
>;

const [WORKED, FAILED, WRONG_USE] = [0, 1, 2];

function givenArguments() {
	const args = process.argv.slice(1);
	// In development the app itself comes first.
	if (process.defaultApp)
		args.splice(
			args.findIndex((arg) => !arg.startsWith("-")),
			1,
		);
	return args;
}

/** The project in "showrun demo.showrun", which opens in the editor. */
export function takeProject(): string | null {
	const file = readProjectFile(givenArguments());
	return file && existsSync(file) ? path.resolve(file) : null;
}

/**
 * The command this program was started with, or null when it was only opened.
 * What needs no window is answered right here, and the program ends.
 */
export function takeCommand(): AppCommand | null {
	const command = readCommandLine(givenArguments());
	if (!command) return null;
	switch (command.do) {
		case "help":
			process.stdout.write(HELP);
			return process.exit(WORKED);
		case "version":
			process.stdout.write(`${app.getVersion()}\n`);
			return process.exit(WORKED);
		case "nothing":
			process.stderr.write(`${command.why}\nTry: showrun help\n`);
			return process.exit(WRONG_USE);
	}
	if (!command.isVerbose) {
		for (const kind of ["log", "info", "debug", "warn", "error"] as const)
			console[kind] = () => undefined;
		app.commandLine.appendSwitch("log-level", "3");
	}
	return command;
}

type CommandParts = {
	shoot: ShootParts;
	editor: EditorParts;
	hiddenScreen: ServeParts;
	liveCheck: LiveCheckParts;
};

/**
 * Electron takes these signals when the app gets ready, also from listeners that
 * a package set before. Only a first listener takes them back.
 */
function listenFor(signal: NodeJS.Signals, listener: () => void) {
	const others = process.rawListeners(signal);
	process.removeAllListeners(signal);
	process.on(signal, listener);
	for (const other of others) process.on(signal, other as () => void);
}

/** Does what the command says. Gives the exit code of the program. */
export async function runCommand(command: AppCommand, parts: CommandParts): Promise<number> {
	const terminal = createTerminal();
	const { session } = parts.shoot;
	const interrupted = new Promise<never>((_, reject) => {
		let isStopping = false;
		const interrupt = () => {
			const status = session.status();
			// A recording ends by itself after that. Asked twice, nothing is waited for.
			if (!isStopping && status && !isOver(status)) session.stop();
			else reject(new Error("Stopped."));
			isStopping = true;
		};
		for (const signal of ["SIGINT", "SIGTERM"] as const) listenFor(signal, interrupt);
	});
	try {
		await Promise.race([carryOut(command, parts, terminal), interrupted]);
		return WORKED;
	} catch (error) {
		terminal.say(error instanceof Error ? error.message : String(error));
		return FAILED;
	}
}

async function carryOut(
	command: AppCommand,
	{ shoot, editor, hiddenScreen, liveCheck }: CommandParts,
	terminal: Terminal,
): Promise<void> {
	if (command.do === "hiddenScreen") return serveHiddenScreen(hiddenScreen);
	if (command.do === "liveCheck") return checkLive(liveCheck, terminal);
	if (command.do === "draftFilm") return writeDraft(command, terminal);
	if (command.do === "film") return showFilm(command, terminal);
	if (command.do === "render") {
		const projectPath = await checkProject(command.project, command.outputs);
		const base = path.resolve(command.folder ?? ".");
		const outputs = command.outputs.map((output) => ({
			...output,
			file: path.resolve(base, output.file),
		}));
		await makeFiles(createProjectEditor(projectPath, editor), outputs, terminal);
		return;
	}

	const script = await loadScript(command.script);
	const name = path.basename(script.path);
	const demo = name.replace(/\.ya?ml$/i, "");
	const outputs = (command.isCheck ? [] : outputsOf(script, command)).map((output) =>
		output.kind === "guide" ? { title: demo, ...output } : output,
	);
	// A webcam isn't used again in a new take.
	const { project } = script.last as { project?: { editor: object } };
	if (project)
		await checkNeededFiles({ editor: { ...project.editor, webcam: undefined } }, outputs);
	if (script.last.file.target?.kind !== "web")
		terminal.say(`Playing ${name}. Leave the mouse and the keyboard alone.`);
	const projectPath = await shootScript(script, shoot, {
		isCheck: command.isCheck,
		isWatched: process.stdout.isTTY === true && !process.env.CI,
		problemPicture: path.resolve(
			command.folder ?? path.dirname(script.path),
			`${demo}-problem.png`,
		),
		terminal,
	});
	if (!projectPath) {
		terminal.say(`${name} still works.`);
		return;
	}
	const open = createProjectEditor(projectPath, editor);
	if (!script.look) await dressUp(open);
	await makeFiles(open, outputs, terminal);
	await open.saved();
	terminal.say(`To edit it: ${projectPath}`);
}

async function writeDraft(
	{ project, film }: { project: string; film: string },
	terminal: Terminal,
) {
	terminal.progress(`Reading ${path.basename(project)}`);
	await saveDraft(project, film);
	terminal.say(
		`Made ${film}. Change its words, then look at it with: showrun film ${film} film.png`,
	);
}

async function showFilm(
	{ film: file, file: target, size }: { film: string; file: string; size: FilmSize },
	terminal: Terminal,
) {
	const name = path.basename(target);
	terminal.progress(`Reading ${path.basename(file)}`);
	const film = await loadFilm(file, size);
	for (const note of film.notes) terminal.say(`Note: ${note}`);
	const onProgress = (share: number) => terminal.progress(`Drawing ${name}`, share);
	if (/\.png$/i.test(target)) await pictureFilm(film, path.resolve(target), { onProgress });
	else await makeFilm(film, path.resolve(target), { song: film.song, onProgress });
	const { seconds } = film.score;
	terminal.say(
		`Made ${target} (${film.plan.scenes.length} scenes, ${seconds.toFixed(1)} seconds)`,
	);
}

/** What the editor does by itself with a new recording: it cuts the waiting, and zooms. */
async function dressUp(editor: ProjectEditor) {
	// A video without clicks has nothing to zoom to.
	for (const edit of [{ action: "steps", op: "cut_waiting" }, { action: "auto_zoom" }])
		await editor.edit(edit).catch((error) => console.warn("Left out:", edit, error));
}
