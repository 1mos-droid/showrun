import { ipcMain } from "electron";
import { type AgentStepsFile, readAgentSteps, readPoint } from "../../../src/shared/agentSteps";
import {
	applyStepsChange,
	type TakeStepsChange,
	type TakeStepsCommand,
} from "../../../src/shared/takeSteps";
import {
	changeTakeSteps,
	loadTakeSteps,
	readLabelAt,
	readTakeStill,
	readTakeTargets,
} from "../../agent/steps/takeSteps";
import { readColorPicture } from "../../agent/steps/videoPictures";
import { isTrustedRenderer } from "../../trustedRenderer";
import { getFfmpegBinaryPath } from "../ffmpeg/binary";
import { plainResult } from "../plainResult";
import { isAllowedLocalMediaPath } from "../project/manager";
import { normalizeVideoSourcePath } from "../utils";

// The steps of a take for the editor.

/** Only what makes sense is saved, whatever the editor sends. */
function apply(now: AgentStepsFile, change: TakeStepsChange): AgentStepsFile {
	const changed = readAgentSteps(applyStepsChange(now, change));
	if (!changed) throw new Error("These steps can't be saved.");
	return changed;
}

/** JPEG is only made at sizes that make sense. */
const widthOf = (width: unknown) =>
	typeof width === "number" && width >= 64 && width <= 1920 ? Math.round(width) : 960;
const momentOf = (ms: unknown) =>
	typeof ms === "number" && Number.isFinite(ms) ? Math.max(0, ms) : 0;

async function run(command: TakeStepsCommand): Promise<unknown> {
	const videoPath = normalizeVideoSourcePath(command.videoPath);
	if (!videoPath || !(await isAllowedLocalMediaPath(videoPath)))
		throw new Error("Showrun can't open this recording.");
	switch (command.do) {
		case "load":
			return loadTakeSteps(videoPath);
		case "read":
			return readTakeTargets(videoPath);
		case "still":
			return readTakeStill(videoPath);
		case "change":
			return changeTakeSteps(videoPath, (now) => apply(now, command.change));
		case "picture": {
			const ffmpeg = await getFfmpegBinaryPath();
			const image = await readColorPicture(
				ffmpeg,
				videoPath,
				momentOf(command.ms),
				widthOf(command.width),
			);
			return `data:image/jpeg;base64,${image.toString("base64")}`;
		}
		case "label": {
			const at = readPoint(command.at);
			if (!at) throw new Error("That isn't a place in the picture.");
			return readLabelAt(videoPath, momentOf(command.ms), at);
		}
	}
}

export function registerTakeStepsHandlers() {
	ipcMain.handle("take-steps", (event, command: TakeStepsCommand) => {
		if (!isTrustedRenderer(event)) throw new Error("Invalid renderer");
		return plainResult(() => run(command));
	});
}
