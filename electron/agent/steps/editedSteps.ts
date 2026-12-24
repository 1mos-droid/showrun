import { setTimeout as delay } from "node:timers/promises";
import type { AgentStepsFile } from "../../../src/shared/agentSteps";
import type { EditedSteps } from "../../../src/shared/editedSteps";

// An agent that puts texts and zooms into its recording needs the times of the
// edited video. Only the editor knows them, because waiting time is cut out
// there, and people cut, too.

/** The editor gets this long to open a recording that was just stopped. */
const OPENING_MS = 10_000;
/** A new recording is normally cut by then. */
const PREPARING_MS = 40_000;
const PAUSE_MS = 500;

/** The editor can show another recording. */
const isAbout = ({ shown }: EditedSteps, { steps }: AgentStepsFile) =>
	steps.some(({ id }) => id in shown);

/** When the editor's video shows these steps, or null when it doesn't show this recording. */
export async function findEditedSteps(
	file: AgentStepsFile,
	{
		ask,
		isOpening,
		openingMs = OPENING_MS,
		preparingMs = PREPARING_MS,
		pauseMs = PAUSE_MS,
	}: {
		/** Asks the editor. Null when there is none. */
		ask(): Promise<EditedSteps | null>;
		/** Whether the editor may still open with this recording. */
		isOpening: boolean;
		openingMs?: number;
		preparingMs?: number;
		pauseMs?: number;
	},
): Promise<EditedSteps | null> {
	const startedAt = Date.now();
	for (;;) {
		const answer = await ask().catch(() => null);
		const edited = answer && isAbout(answer, file) ? answer : null;
		if (edited && !edited.isPreparing) return edited;
		const patienceMs = edited ? preparingMs : isOpening ? openingMs : 0;
		if (Date.now() - startedAt + pauseMs > patienceMs) return edited;
		await delay(pauseMs);
	}
}
