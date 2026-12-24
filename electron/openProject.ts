import { waitFor } from "./agent/recordingControl";
import type { OpenProject } from "./agent/shootTools";
import { currentProjectPath } from "./ipc/state";

/** The editor saves by itself right after a change. Longer than this, something is wrong. */
const SAVING_MS = 10_000;

/**
 * The project in the editor, for something that works with its file. Showrun
 * also changes a new recording by itself, for example with automatic zooms, so
 * it may be saving right now.
 */
export async function openProject(isSaved: () => boolean): Promise<OpenProject> {
	if (currentProjectPath) await waitFor(isSaved, SAVING_MS);
	return { path: currentProjectPath, isUnsaved: !isSaved() };
}
