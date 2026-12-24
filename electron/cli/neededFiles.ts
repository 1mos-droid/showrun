import fs from "node:fs/promises";
import path from "node:path";
import { normalizeVideoSourcePath } from "../ipc/utils";
import type { Output } from "../script/outputs";

type Editor = {
	webcam?: { enabled?: boolean; sourcePath?: string | null };
	audioTracks?: { sourcePath?: string | null }[];
	audioRegions?: { audioPath?: string }[];
};

/**
 * Says so when a sound or the webcam video of a project is gone. Otherwise the
 * whole video would be drawn before the missing file is noticed.
 */
export async function checkNeededFiles(
	project: unknown,
	outputs: readonly Output[],
): Promise<void> {
	const { webcam, audioTracks, audioRegions } = (project as { editor?: Editor }).editor ?? {};
	const hasSound = outputs.some(({ kind }) => kind === "video");
	const needed = [
		webcam?.enabled ? webcam.sourcePath : null,
		...((hasSound && audioTracks) || []).map((track) => track.sourcePath),
		...((hasSound && audioRegions) || []).map((region) => region.audioPath),
	];
	for (const saved of needed) {
		const file = normalizeVideoSourcePath(saved);
		if (file && !(await fs.stat(file).catch(() => null)))
			throw new Error(`A file of this project is gone: ${path.basename(file)}`);
	}
}
