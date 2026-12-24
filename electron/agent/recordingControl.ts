import type { AgentStartOptions } from "../../src/shared/agentStart";
import type { AgentStepsTarget } from "../../src/shared/agentSteps";
import type { AgentDesktop } from "./electronDesktop";
import { HyprlandDesktop } from "./hyprlandDesktop";
import {
	clearPendingSelection,
	isPickerConfigured,
	type ShareTarget,
	writePendingSelection,
} from "./sharePicker";
import type { StepRecorder } from "./stepLog";

// Starts and stops a recording for someone who isn't at the recording bar: an
// agent, or Showrun itself when it shoots a demo again.

const START_TIMEOUT_MS = 90_000;
/** The person answers the system's sharing dialog, which can take a while. */
const SYSTEM_PICKER_TIMEOUT_MS = 180_000;
const STOP_TIMEOUT_MS = 30_000;
/** How long a screen choice stays after capture starts. */
const SELECTION_GRACE_MS = 15_000;

/** A part of a screen, from its top left, in points. */
export type RecordedArea = { x: number; y: number; width: number; height: number };

export type AgentRecordingControl = {
	isRecording(): boolean;
	/** Logs what the agent does during a take; nothing is logged without it. */
	steps?: StepRecorder;
	/**
	 * Chooses what the next recording captures, on desktops where Showrun picks
	 * the source itself (not Hyprland, whose screen-share picker chooses).
	 */
	selectSource?(
		target:
			| { kind: "screen"; displayId: number; area?: RecordedArea }
			| { kind: "window"; address: string },
	): Promise<boolean>;
	/**
	 * Asks the recorder to start, opening the recording bar first when it is
	 * closed; false when no recorder can take the request.
	 */
	requestStart(options?: AgentStartOptions): boolean;
	/** Withdraws a start request that did not lead to a recording. */
	cancelStart?(): void;
	requestStop(): void;
};

export type PickerContext = { scriptPath: string | null; env: NodeJS.ProcessEnv };

/** What to record. A window goes by its address from the window list. */
export type RecordingChoice = { screen: string; area?: RecordedArea } | { window: string };

export function waitFor(
	condition: () => boolean,
	timeoutMs: number,
	signal?: AbortSignal,
): Promise<boolean> {
	return new Promise((resolve) => {
		const deadline = Date.now() + timeoutMs;
		const check = () => {
			if (condition()) return resolve(true);
			if (signal?.aborted || Date.now() >= deadline) return resolve(false);
			setTimeout(check, 200);
		};
		check();
	});
}

/** The screens and windows there are to record, for someone to choose from. */
export async function describeSources(desktop: AgentDesktop): Promise<string> {
	const [monitors, windows] = await Promise.all([desktop.monitors(), desktop.windows()]);
	const screens = monitors.map((m) => `- screen "${m.name}"${m.focused ? " (focused)" : ""}`);
	const apps = windows
		.slice(0, 20)
		.map(
			(w) =>
				`- window "${w.address}": ${w.title || "(untitled)"}${w.appClass ? ` [${w.appClass}]` : ""}`,
		);
	const note =
		desktop.sourcePicker === "system"
			? [
					`On ${desktop.name} the system's own dialog asks the user what to record, a screen or a window. Pass any screen; the user picks in the dialog.`,
				]
			: [];
	return [...screens, ...apps, ...note].join("\n");
}

export function createRecordingControl({
	desktop,
	recording,
	picker,
}: {
	desktop: AgentDesktop;
	recording: AgentRecordingControl;
	picker: PickerContext;
}) {
	let starting = false;

	/** The choice as each part of the start needs it. */
	async function resolve(choice: RecordingChoice) {
		if ("screen" in choice) {
			const { screen, area } = choice;
			const { id } = await desktop.monitor(screen);
			return {
				label: area ? `a part of screen ${screen}` : `screen ${screen}`,
				share: (area
					? { kind: "region", monitor: screen, ...area }
					: { kind: "screen", monitor: screen }) satisfies ShareTarget,
				source:
					id === undefined
						? null
						: { kind: "screen" as const, displayId: id, ...(area ? { area } : {}) },
				target: {
					kind: "screen",
					name: screen,
					...(area ? { area } : {}),
				} satisfies AgentStepsTarget,
			};
		}
		const wanted = choice.window.toLowerCase();
		const match = (await desktop.windows()).find((w) => w.address.toLowerCase() === wanted);
		if (!match)
			throw new Error(
				`No open window has address ${choice.window}. Choices:\n${await describeSources(desktop)}`,
			);
		const { address, title, appClass } = match;
		return {
			label: `window ${choice.window}`,
			share: { kind: "window", address } satisfies ShareTarget,
			source: { kind: "window" as const, address },
			target: {
				kind: "window",
				title,
				...(appClass ? { app: appClass } : {}),
			} satisfies AgentStepsTarget,
		};
	}

	const request = (options: AgentStartOptions) => {
		if (!recording.requestStart(options)) throw new Error("The recorder window is not open");
	};

	/** Waits for capture to begin, or takes the request back. */
	const started = async (timeoutMs: number, signal?: AbortSignal) => {
		const isRunning = await waitFor(() => recording.isRecording(), timeoutMs, signal);
		if (!isRunning) recording.cancelStart?.();
		return isRunning;
	};

	async function begin(
		choice: RecordingChoice,
		options: AgentStartOptions,
		signal?: AbortSignal,
	) {
		const { label, share, source, target } = await resolve(choice);
		recording.steps?.setTarget(target);
		if (desktop.sourcePicker === "system") {
			// The system's own dialog asks the person what to share.
			request(options);
			if (!(await started(SYSTEM_PICKER_TIMEOUT_MS, signal)))
				throw new Error(
					"Recording did not start. The system's screen-sharing dialog may be waiting for the user: ask them to pick what to record there.",
				);
			const what = "screen" in choice ? label : "the right window";
			return `Recording started. On ${desktop.name} the system asks the user what to share, so check with them that ${what} was picked.`;
		}
		if (!(desktop instanceof HyprlandDesktop)) {
			// Showrun picks the source itself here; no system picker is involved.
			if (!source || !(await recording.selectSource?.(source)))
				throw new Error("Showrun could not select that screen or window to record");
			request(options);
			if (!(await started(START_TIMEOUT_MS, signal)))
				throw new Error(
					"Recording did not start. A permission prompt or error may be waiting: take a screenshot.",
				);
			return `Recording ${label}`;
		}

		const automatic =
			picker.scriptPath !== null && isPickerConfigured(picker.scriptPath, picker.env);
		const selection = automatic ? writePendingSelection(share, picker.env) : undefined;
		const withdraw = () => selection && clearPendingSelection(picker.env, selection);
		try {
			request(options);
		} catch (error) {
			withdraw();
			throw error;
		}
		const isRunning = await started(START_TIMEOUT_MS, signal);
		// The cursor-tracking session can ask the portal just after capture
		// starts, so keep the choice briefly before withdrawing it. Only this
		// choice goes, never one a later recording made.
		if (selection) setTimeout(withdraw, isRunning ? SELECTION_GRACE_MS : 0).unref?.();
		if (!isRunning)
			throw new Error(
				automatic
					? "Recording did not start. An error dialog or permission prompt may be waiting: take a screenshot."
					: "Recording did not start. Hyprland's screen-share picker is waiting for a choice: take a screenshot and pick the same screen or window, or call set_up_screen_picker so Showrun answers it next time.",
			);
		return automatic
			? `Recording ${label}`
			: `Recording started. Showrun could not choose ${label} for you because Hyprland's picker is not set up for it, so check that the right one was picked. Call set_up_screen_picker, with the user's agreement, to skip the picker next time.`;
	}

	return {
		/** Records a screen or a window, and says in words what it did. Waits until capture begins. */
		async start(
			choice: RecordingChoice,
			options: AgentStartOptions = {},
			signal?: AbortSignal,
		) {
			// Two starts at once would race for the same picker choice and recorder.
			if (starting)
				throw new Error(
					"Another recording is already starting. Wait for it, then call recording_status.",
				);
			starting = true;
			try {
				return await begin(choice, options, signal);
			} finally {
				starting = false;
				// A take started by hand later on records something else.
				if (!recording.isRecording()) recording.steps?.setTarget(undefined);
			}
		},
		/** False when the recorder didn't stop in time. */
		async stop() {
			recording.requestStop();
			return waitFor(() => !recording.isRecording(), STOP_TIMEOUT_MS);
		},
		isStarting: () => starting,
	};
}

export type RecordingControl = ReturnType<typeof createRecordingControl>;
