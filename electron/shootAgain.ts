import path from "node:path";
import { BrowserWindow, ipcMain } from "electron";
import { isOver, type ShootCommand, type ShootStatus } from "../src/shared/shootAgain";
import { waitFor } from "./agent/recordingControl";
import type { ShootService } from "./agent/shootTools";
import { createShootAgain, type ShootParts } from "./agent/steps/shootAgain";
import { recordDemo } from "./agentDemo";
import { demoFromPlan } from "./agentDemoSteps";
import { plainResult } from "./ipc/plainResult";
import { getProjectsDir } from "./ipc/project/manager";
import { agentSteps, isTakePaused, recordedArea } from "./ipc/recording/agentSteps";
import { updateSavedProjectLibrary } from "./ipc/register/project";
import { getRecordingsDir } from "./ipc/utils";
import { openProject } from "./openProject";
import { recordingHandover } from "./recordingHandover";
import { askRenderer } from "./rendererRequests";
import { chooseScriptFile } from "./script/chooseScriptFile";
import { saveScript } from "./script/saveScript";
import { createShootAgainWindow } from "./shootAgainWindow";
import { isTrustedRenderer } from "./trustedRenderer";

// Connects "Shoot again" to the windows of the app: the editor that starts it,
// the recording bar, the small window that asks, and the editor that opens the
// new project afterwards.

type Windows = {
	isRecording(): boolean;
	getHud(): BrowserWindow | null;
	/** Whether clicks go through the recording bar's window where that shows nothing. */
	isHudClickThrough(): boolean;
	getEditor(): BrowserWindow | null;
	/** Both have to be right before the editor can make room for a recording. */
	isEditorSaved(): boolean;
	isExporting(): boolean;
	showRecordingHud(origin: BrowserWindow | null, options?: { hideEditor?: boolean }): void;
	leaveRecordingHud(): void;
};

/** The recording bar, as the session sees it. */
function recordingBar(windows: Windows): ShootParts["bar"] {
	let editor: BrowserWindow | null = null;
	const ask = (op: "status" | "pause" | "resume", recordingId?: string) => {
		const hud = windows.getHud();
		if (!hud || hud.isDestroyed()) throw new Error("The recording bar is closed.");
		return askRenderer<{ status: string; recordingId?: string }>(hud.webContents, {
			kind: "capture",
			op,
			...(recordingId ? { recordingId } : {}),
		});
	};
	const change = async (op: "pause" | "resume") => {
		const { recordingId } = await ask("status");
		await ask(op, recordingId);
	};
	return {
		async open() {
			editor = windows.getEditor();
			windows.showRecordingHud(editor, { hideEditor: true });
			// It stays until the bar can be used.
			const isGone = () => !editor || editor.isDestroyed() || !editor.isVisible();
			await waitFor(isGone, 15_000);
		},
		close() {
			if (editor && !editor.isDestroyed()) windows.leaveRecordingHud();
			editor = null;
		},
		isBusy: async () => (await ask("status")).status !== "idle",
		pause: () => change("pause"),
		resume: () => change("resume"),
	};
}

export function registerShootAgain(windows: Windows): ShootService {
	const session = createShootAgain({
		steps: agentSteps,
		isRecording: windows.isRecording,
		isPaused: isTakePaused,
		recordedArea,
		bar: recordingBar(windows),
		async recordWebPage(url, plan, beside, signal, device) {
			const folder = beside ? path.dirname(beside) : await getRecordingsDir();
			const result = await recordDemo(demoFromPlan(url, plan, device), folder, signal, plan);
			if ("error" in result) throw new Error(result.error);
			return path.join(folder, result.file);
		},
		projectsDir: getProjectsDir,
		addToLibrary: (projectPath) => updateSavedProjectLibrary(projectPath),
	});
	recordingHandover.set({
		takeOver: session.takeOver,
		leave() {
			if (session.status()?.phase === "starting") session.stop();
		},
	});

	const questions = createShootAgainWindow({
		onClosed: () => session.stop(),
		barBounds() {
			const hud = windows.isHudClickThrough() ? null : windows.getHud();
			return hud && !hud.isDestroyed() && hud.isVisible() ? hud.getBounds() : null;
		},
	});
	session.onChange((status) => {
		for (const window of BrowserWindow.getAllWindows())
			if (!window.isDestroyed()) window.webContents.send("shoot-again-status", status);
		if (status.asks === "person") followWith(status);
	});
	function followWith(status: ShootStatus) {
		if (isOver(status)) questions.close();
		else if (status.phase === "starting") questions.prepare();
		questions.show(status.question, session.area());
	}

	const project = () => openProject(windows.isEditorSaved, windows.isExporting);
	async function current() {
		const { path: projectPath, isUnsaved } = await project();
		if (!projectPath) throw new Error("Save this project first.");
		return { projectPath, isUnsaved };
	}
	async function run(command: ShootCommand, sender: Electron.WebContents): Promise<unknown> {
		switch (command.do) {
			case "describe":
				return session.describe((await current()).projectPath);
			case "start": {
				const { projectPath, isUnsaved } = await current();
				if (isUnsaved) throw new Error("Save this project first.");
				return session.start({ ...command.request, projectPath }, "person");
			}
			case "answer":
				return session.answer(command.id, command.answer);
			case "pointer":
				return session.pointer();
			case "stop":
				return session.stop();
			case "status":
				return session.status();
			case "seen":
				return session.markSeen(command.version);
			case "saveScript": {
				const { projectPath } = await current();
				const file = await chooseScriptFile(sender, projectPath, command.title);
				return file && saveScript(projectPath, file);
			}
		}
	}
	ipcMain.handle("shoot-again", (event, command: ShootCommand) => {
		if (!isTrustedRenderer(event)) throw new Error("Invalid renderer");
		return plainResult(() => run(command, event.sender));
	});
	return { session, openProject: project, saveScript };
}
