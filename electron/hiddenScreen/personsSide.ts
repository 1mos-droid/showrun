import { spawn } from "node:child_process";
import { app, type BrowserWindow, dialog, shell } from "electron";
import { HIDDEN_SCREEN } from "../cli/commandLine";
import { replaceApprovedSessionLocalReadPaths } from "../ipc/project/manager";
import { resolveRecordingSession } from "../ipc/project/session";
import {
	setCurrentProjectPath,
	setCurrentRecordingSession,
	setCurrentVideoPath,
} from "../ipc/state";
import type { HiddenTake } from "./link";

// What the hidden screen needs from the app that the person sees: a second
// Showrun to run there, and an editor for what that one records.

/** This program again, with the same projects and settings. */
export function startOnHiddenScreen(env: NodeJS.ProcessEnv) {
	const { commandLine } = app;
	const args = [
		"--ozone-platform=x11",
		...(commandLine.hasSwitch("no-sandbox") ? ["--no-sandbox"] : []),
		...(commandLine.hasSwitch("user-data-dir")
			? [`--user-data-dir=${commandLine.getSwitchValue("user-data-dir")}`]
			: []),
		...(app.isPackaged ? [] : [app.getAppPath()]),
		HIDDEN_SCREEN,
	];
	return spawn(process.execPath, args, {
		env,
		stdio: ["ignore", "inherit", "inherit", "ipc"],
	});
}

/**
 * Opens a take like any other, but without coming to the front: the person is
 * doing something else.
 */
export async function openHiddenTake(
	{ videoPath, projectPath, problem }: HiddenTake,
	editor: {
		findEditor(): BrowserWindow | null;
		/** It has something to lose. */
		isBusy(): boolean;
		createEditor(): unknown;
	},
) {
	if (problem) return dialog.showErrorBox("Showrun", problem);
	if (!videoPath) return;
	const session = (await resolveRecordingSession(videoPath)) ?? {
		videoPath,
		webcamPath: null,
		timeOffsetMs: 0,
	};
	// Nothing that is open gets lost. Showrun lists the new take with the others.
	if (editor.isBusy()) return shell.showItemInFolder(projectPath ?? videoPath);
	setCurrentProjectPath(projectPath);
	setCurrentVideoPath(videoPath);
	setCurrentRecordingSession(session);
	await replaceApprovedSessionLocalReadPaths([session.videoPath, session.webcamPath]);
	const open = editor.findEditor();
	if (open) open.reload();
	else editor.createEditor();
}
