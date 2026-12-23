import { createStepLog } from "../../agent/stepLog";
import { isPointInRect, normalizePointInRect } from "../cursor/hyprlandShare";
import type { ScreenPoint } from "../cursor/linuxWaylandPointer";
import { getCursorCaptureElapsedMs, recordedAreaPoint } from "../cursor/telemetry";
import { isCursorCaptureActive, portalShare, portalShareRect } from "../state";

let startedAtMs = 0;

function locate(point: ScreenPoint) {
	// A share being followed is the recording, even while it is off screen.
	if (portalShare)
		return portalShareRect && isPointInRect(point, portalShareRect)
			? normalizePointInRect(point, portalShareRect)
			: null;
	// Windows, areas and displays map like the cursor data does.
	return recordedAreaPoint(point);
}

/** The running take's agent steps, timed like its cursor data. */
export const agentSteps = createStepLog({
	// The portal recorder on GNOME and KDE tracks the cursor itself, so there
	// the clock is the time since capture began.
	elapsedMs: () =>
		isCursorCaptureActive ? getCursorCaptureElapsedMs() : Date.now() - startedAtMs,
	locate,
});

/**
 * Saves the finished take's steps. `nativeStop` is for a native recorder that
 * finishes its video before the recording is marked as stopped. The video
 * matters more, so a failure only warns.
 */
export async function saveAgentSteps(videoPath: string, options: { nativeStop?: boolean } = {}) {
	try {
		await agentSteps.save(videoPath, options);
	} catch (error) {
		console.warn("Failed to save the agent's steps:", error);
	}
}

export function beginAgentSteps(recordingStartedAtMs?: number) {
	startedAtMs = recordingStartedAtMs ?? Date.now();
	agentSteps.begin();
}
