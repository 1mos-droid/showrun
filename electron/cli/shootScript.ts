import fs from "node:fs/promises";
import path from "node:path";
import { sayReshootNote } from "../../src/shared/reshootWords";
import { describePlace, isOver, type ShootStatus } from "../../src/shared/shootAgain";
import { findProgram } from "../agent/desktopControl";
import { DESKTOP_PROGRAMS, desktopKind } from "../agent/desktopKind";
import type { AgentDesktop } from "../agent/electronDesktop";
import { type AgentRecordingControl, createRecordingControl } from "../agent/recordingControl";
import { firstTake, type LastTake, loadLastTake } from "../agent/steps/lastTake";
import type { ShootAgain } from "../agent/steps/shootAgain";
import { type DemoScript, readDemoScript, type ScriptStep } from "../script/demoScript";
import { type Output, readOutput } from "../script/outputs";
import { privateVariable } from "../script/scriptPlan";
import { ScriptError } from "../script/scriptValues";
import type { Terminal } from "./terminal";

// "showrun shoot": plays a script on the desktop and records it.

export type ShootParts = {
	session: ShootAgain;
	recording: AgentRecordingControl;
	createDesktop(): AgentDesktop | null;
	/** What lets Hyprland share the right thing without asking, if it is set up. */
	pickerScript: string | null;
};

export type ScriptFile = DemoScript & { path: string; last: LastTake };

/** Reads a script with the recording that its look was made for. */
export async function loadScript(file: string): Promise<ScriptFile> {
	const scriptPath = path.resolve(file);
	const content = await fs.readFile(scriptPath, "utf8").catch(() => {
		throw new Error(`There is no script ${file}.`);
	});
	const name = path.basename(file);
	let script: DemoScript;
	try {
		script = readDemoScript(content);
	} catch (error) {
		if (error instanceof ScriptError) throw new Error(`${name}: ${error.message}`);
		throw error;
	}
	const { record, look, steps } = script;
	if (!look) {
		if (!record) throw new Error(`${name} doesn't say what to record.`);
		return { ...script, path: scriptPath, last: firstTake(scriptPath, record, steps) };
	}
	const last = await loadLastTake(path.resolve(path.dirname(scriptPath), look), steps).catch(
		(error: Error) => {
			const isGone = (error as NodeJS.ErrnoException).code === "ENOENT";
			throw new Error(`${look}: ${isGone ? "This file is gone." : error.message}`);
		},
	);
	const was = last.file.target;
	if (!record && !was)
		throw new Error(`${name} needs "record:", because ${look} doesn't say what it shows.`);
	// The size of the last take is still right for the same thing under another name.
	const target = record && {
		...(was?.size && was.kind === record.kind ? { size: was.size } : {}),
		...record,
	};
	return {
		...script,
		path: scriptPath,
		last: { ...last, file: { ...last.file, ...(target ? { target } : {}) } },
	};
}

/** What the script makes, or the command said instead, with absolute paths. */
export function outputsOf(
	script: Pick<ScriptFile, "path" | "outputs" | "steps">,
	{ outputs, folder }: { outputs: readonly Output[]; folder?: string },
): Output[] {
	const own = path.dirname(script.path);
	const usual = readOutput({
		file: `${path.basename(script.path).replace(/\.ya?ml$/i, "")}.mp4`,
	});
	const list = outputs.length ? outputs : (script.outputs ?? [usual]);
	const base = folder ? path.resolve(folder) : outputs.length ? process.cwd() : own;
	const hasChapters = script.steps.some(({ action }) => action === "chapter");
	if (!hasChapters && list.some(({ kind }) => kind === "chapters"))
		throw new Error(
			"There are no chapters for the GIFs. Add steps like “chapter: First steps”.",
		);
	return list.map((output) => ({ ...output, file: path.resolve(base, output.file) }));
}

/** The private texts by the step that types them, from the environment. */
export function readPrivateTexts(
	plan: readonly ScriptStep[],
	env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
	const texts: Record<string, string> = {};
	const missing = new Set<string>();
	for (const step of plan) {
		if (!step.secret) continue;
		const variable = privateVariable(step.private ?? "text");
		const text = env[variable];
		if (text) texts[step.id] = text;
		else missing.add(variable);
	}
	if (missing.size)
		throw new Error(
			`This demo types private text. Put it in ${[...missing].join(" and ")} and try again.`,
		);
	return texts;
}

function connect({ createDesktop, session, recording, pickerScript }: ShootParts) {
	const kind = desktopKind();
	const missing = DESKTOP_PROGRAMS[kind].filter((program) => !findProgram(program));
	if (missing.length)
		throw new Error(`Showrun needs ${missing.join(" and ")} to move the mouse and type here.`);
	const desktop = createDesktop();
	if (!desktop) throw new Error("Showrun can't move the mouse and type on this system yet.");
	const picker = { scriptPath: pickerScript, env: process.env };
	const control = createRecordingControl({ desktop, recording, picker });
	const disconnect = session.connect({ desktop, control });
	return {
		desktop,
		close() {
			disconnect();
			desktop.close?.();
		},
	};
}

/** How long an app may take to start, and to answer a click, on a computer that nobody watches. */
const PATIENCE = { startMs: 60_000, stepMs: 30_000 };

/** Plays the script, and records it unless it is only a check. Gives the new project. */
export async function shootScript(
	script: ScriptFile,
	parts: ShootParts,
	{
		isCheck,
		isWatched,
		problemPicture,
		terminal,
	}: {
		isCheck: boolean;
		/** Someone is there to answer. */
		isWatched: boolean;
		/** Where a picture of the screen goes when a step can't be done. */
		problemPicture: string;
		terminal: Terminal;
	},
): Promise<string | null> {
	const { session } = parts;
	const { last } = script;
	const texts = readPrivateTexts(last.plan);
	const connection = last.file.target?.kind === "web" ? null : connect(parts);
	const show = (status: ShootStatus) => {
		const text = sayStatus(status, isCheck);
		if (text) terminal.progress(text, status.progress);
	};
	const stopListening = session.onChange(show);
	try {
		await session.start(
			{ projectPath: last.projectPath, texts },
			isWatched ? "person" : "nobody",
			{
				last,
				isRehearsal: isCheck,
				...(isWatched ? {} : { patience: PATIENCE }),
				async onProblem() {
					if (!connection) return;
					const { desktop } = connection;
					const picture = await desktop.screenshot(await desktop.monitor());
					await fs.mkdir(path.dirname(problemPicture), { recursive: true });
					await fs.writeFile(problemPicture, picture);
					terminal.say(`What the screen showed: ${problemPicture}`);
				},
			},
		);
		await new Promise<void>((resolve) => {
			const stop = session.onChange((status) => {
				if (!isOver(status)) return;
				stop();
				resolve();
			});
			const status = session.status();
			if (!status || isOver(status)) resolve();
		});
		const status = session.status();
		if (status?.phase === "failed") throw new Error(status.message ?? "It didn't work.");
		if (status?.phase !== "done")
			throw new Error("Stopped before it was done, so nothing was made.");
		for (const note of status.result?.report.notes ?? [])
			terminal.say(`Note: ${sayReshootNote(note)}`);
		return status.result?.projectPath ?? null;
	} finally {
		stopListening();
		connection?.close();
	}
}

function sayStatus({ phase, step, question }: ShootStatus, isCheck: boolean): string | null {
	if (question) return "Waiting for your answer in the small window";
	switch (phase) {
		case "reading":
			return "Reading the script and its last take";
		case "starting":
			return isCheck ? "Looking for the first step" : "Starting to record";
		case "playing":
			return step ? describePlace(step) : null;
		case "saving":
			return isCheck ? null : "Saving the recording";
		default:
			return null;
	}
}
