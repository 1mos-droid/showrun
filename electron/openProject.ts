import { waitFor } from "./agent/recordingControl";
import type { OpenProject } from "./agent/shootTools";
import { currentProjectPath } from "./ipc/state";

/** The editor saves by itself right after a change. Longer than this, something is wrong. */
const SAVING_MS = 10_000;

/**
 * The project in the editor, for something that works with its file. Showrun
 * also changes a new recording by itself, for example with automatic zooms, so
 * it may be saving right now. An export can take minutes: that is for the
 * person to wait for.
 */
export async function openProject(
	isSaved: () => boolean,
	isExporting = () => false,
): Promise<OpenProject> {
	if (isExporting()) throw new Error("Showrun is exporting this project. Wait until it is done.");
	if (currentProjectPath) await waitFor(isSaved, SAVING_MS);
	return { path: currentProjectPath, isUnsaved: !isSaved() };
}
