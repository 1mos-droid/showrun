import { createStepLog } from "../../agent/stepLog";
import { getCursorCaptureElapsedMs, recordedAreaBounds } from "../cursor/telemetry";
import { isCursorCaptureActive, portalShare, portalShareRect } from "../state";

// The portal recorder on GNOME and KDE tracks the cursor itself, so there the
// steps keep their own clock: the time since capture began, without its pauses.
let startedAtMs = 0;
let pausedMs = 0;
let pausedAtMs: number | null = null;

/** The running take's agent steps, timed like its cursor data. */
export const agentSteps = createStepLog({
	elapsedMs: () =>
		isCursorCaptureActive
			? getCursorCaptureElapsedMs()
			: (pausedAtMs ?? Date.now()) - startedAtMs - pausedMs,
	// A share being followed is the recording, even while it is off screen.
	area: () => (portalShare ? portalShareRect : recordedAreaBounds()),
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
	pausedMs = 0;
	pausedAtMs = null;
	agentSteps.begin();
}

/** The portal recorder paused: its video stands still until it goes on. */
export function pauseAgentSteps() {
	pausedAtMs ??= Date.now();
}

export function resumeAgentSteps() {
	if (pausedAtMs === null) return;
	pausedMs += Date.now() - pausedAtMs;
	pausedAtMs = null;
}
