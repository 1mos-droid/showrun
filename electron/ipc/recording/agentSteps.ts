import { createStepLog } from "../../agent/stepLog";
import { isPointInRect, normalizePointInRect } from "../cursor/hyprlandShare";
import type { ScreenPoint } from "../cursor/linuxWaylandPointer";
import { capturedDisplay, getCursorCaptureElapsedMs } from "../cursor/telemetry";
import { isCursorCaptureActive, portalShare, portalShareRect } from "../state";

let startedAtMs = 0;

function locate(point: ScreenPoint) {
	// A share being followed is the recording, even while it is off screen.
	const rect = portalShare ? portalShareRect : capturedDisplay()?.bounds;
	return rect && isPointInRect(point, rect) ? normalizePointInRect(point, rect) : null;
}

/** The running take's agent steps, timed like its cursor data. */
export const agentSteps = createStepLog({
	// The portal recorder on GNOME and KDE tracks the cursor itself, so there
	// the clock is the time since capture began.
	elapsedMs: () =>
		isCursorCaptureActive ? getCursorCaptureElapsedMs() : Date.now() - startedAtMs,
	locate,
});

/** Saves the finished take's steps. The video matters more, so a failure only warns. */
export async function saveAgentSteps(videoPath: string) {
	try {
		await agentSteps.save(videoPath);
	} catch (error) {
		console.warn("Failed to save the agent's steps:", error);
	}
}

export function beginAgentSteps(recordingStartedAtMs?: number) {
	startedAtMs = recordingStartedAtMs ?? Date.now();
	agentSteps.begin();
}
