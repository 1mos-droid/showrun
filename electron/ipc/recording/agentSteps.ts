import type { AgentStepsTarget } from "../../../src/shared/agentSteps";
import { monitorNames } from "../../agent/electronDesktop";
import { createStepLog } from "../../agent/stepLog";
import { readTakeCursor } from "../../agent/steps/takeSteps";
import {
	capturedDisplay,
	getCursorCaptureElapsedMs,
	isCursorCapturePaused,
	recordedAreaBounds,
} from "../cursor/telemetry";
import { getSourceArea } from "../sourceArea";
import { isCursorCaptureActive, portalShare, portalShareRect, selectedSource } from "../state";
import { getScreen } from "../utils";

// The portal recorder on GNOME and KDE tracks the cursor itself, so there the
// steps keep their own clock: the time since capture began, without its pauses.
let startedAtMs = 0;
let pausedMs = 0;
let pausedAtMs: number | null = null;

/** What is recorded. Unknown when the system's own dialog asked and doesn't tell. */
function recordedSource(): AgentStepsTarget | undefined {
	if (portalShare?.kind === "screen") return { kind: "screen", name: portalShare.monitor };
	if (portalShare?.kind === "region") {
		const { monitor, x, y, width, height } = portalShare;
		return { kind: "screen", name: monitor, area: { x, y, width, height } };
	}
	if (portalShare) return undefined;
	if (selectedSource?.id?.startsWith("window:")) {
		const { windowTitle, name, appName } = selectedSource;
		return {
			kind: "window",
			title: windowTitle || name,
			...(appName ? { app: appName } : {}),
		};
	}
	const display = capturedDisplay();
	const name = display && monitorNames(getScreen().getAllDisplays()).get(display.id);
	if (!name) return undefined;
	const area = getSourceArea(selectedSource);
	return {
		kind: "screen",
		name,
		...(area
			? { area: { ...area, x: area.x - display.bounds.x, y: area.y - display.bounds.y } }
			: {}),
	};
}

/**
 * The recorded part of the desktop, in points. Unknown for a window that isn't
 * found. A share being followed is the recording, even while it is off screen.
 */
export const recordedArea = () => (portalShare ? portalShareRect : recordedAreaBounds());

/** Whether the running take stands still. */
export const isTakePaused = () =>
	isCursorCaptureActive ? isCursorCapturePaused() : pausedAtMs !== null;

/** The running take's agent steps, timed like its cursor data. */
export const agentSteps = createStepLog({
	elapsedMs: () =>
		isCursorCaptureActive
			? getCursorCaptureElapsedMs()
			: (pausedAtMs ?? Date.now()) - startedAtMs - pausedMs,
	area: recordedArea,
	source: recordedSource,
	cursor: readTakeCursor,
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
