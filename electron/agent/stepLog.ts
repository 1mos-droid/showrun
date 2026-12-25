import {
	AGENT_STEPS_VERSION,
	type AgentStep,
	type AgentStepAction,
	type AgentStepBox,
	type AgentStepPoint,
	type AgentStepsFile,
	type AgentStepsTarget,
	newStepId,
} from "../../src/shared/agentSteps";
import type { EditedSteps } from "../../src/shared/editedSteps";
import type { ScreenPoint } from "../ipc/cursor/linuxWaylandPointer";
import type { CursorTelemetryPoint } from "../ipc/types";
import type { TextBox } from "./screenText";
import { writeStepsFile } from "./steps/stepsFile";
import { addPressTimes, placeSteps, stepsFromCursor } from "./steps/stepsFromCursor";

// Keeps a log of what an agent does while a recording runs. It is what lets
// Showrun shoot a demo again, cut the pauses while the agent thinks, and write
// chapters and captions from the agent's own words. A take someone records by
// hand gets its steps from the clicks when it is saved.

/** Enough for a very long demo; a runaway agent cannot fill memory. */
export const MAX_LOGGED_STEPS = 5000;

/** What a tool adds to its step while it runs. Points and the box are on the desktop. */
export type StepDraft = Omit<
	AgentStep,
	"id" | "action" | "startMs" | "endMs" | "at" | "to" | "box" | "near"
> & {
	/** The step this one plays again; any other step gets an id of its own. */
	id?: string;
	at?: ScreenPoint;
	to?: ScreenPoint;
	/** Around the label. */
	box?: TextBox;
	near?: { text: string; box: TextBox };
};

export type StepRecorder = {
	/**
	 * Runs an action, and logs it when a recording is running and it succeeds.
	 * Work that looks for its target first calls `acting` once it has it, so
	 * the search counts as a pause and not as part of the step.
	 */
	record<T>(
		action: AgentStepAction,
		note: string | undefined,
		work: (draft: StepDraft, acting: () => void) => Promise<T>,
	): Promise<T>;
	/** Starts a chapter now; false when nothing is being recorded. */
	chapter(title: string, id?: string): boolean;
	/** What the next recording captures. */
	setTarget(target: AgentStepsTarget | undefined): void;
	isLogging(): boolean;
	/** The steps of the running take, or of the last one. */
	current(): AgentStepsFile;
};

/** A desktop point as a fraction of the recorded area, or null outside it. */
function pointIn(area: TextBox | null, point: ScreenPoint): AgentStepPoint | null {
	if (!area) return null;
	const cx = (point.x - area.x) / area.width;
	const cy = (point.y - area.y) / area.height;
	return cx >= 0 && cy >= 0 && cx <= 1 && cy <= 1 ? { cx, cy } : null;
}

function boxIn(area: TextBox | null, box: TextBox): AgentStepBox | null {
	if (!area) return null;
	const start = pointIn(area, box);
	const end = pointIn(area, { x: box.x + box.width, y: box.y + box.height });
	if (!start || !end) return null;
	return {
		x: start.cx,
		y: start.cy,
		width: box.width / area.width,
		height: box.height / area.height,
	};
}

const sizeOf = (area: TextBox) => ({
	width: Math.round(area.width),
	height: Math.round(area.height),
});

export function createStepLog(options: {
	/** Milliseconds into the video, pauses left out. */
	elapsedMs: () => number;
	/** The part of the desktop being recorded; null while it isn't known. */
	area: () => TextBox | null;
	/** What the recorder captures, as far as it knows. */
	source?: () => AgentStepsTarget | undefined;
	/** The pointer and its clicks, saved with a finished video. */
	cursor?: (videoPath: string) => Promise<CursorTelemetryPoint[]>;
	/** What a wheel notch scrolls, where steps keep a page's points, as web demos do. */
	notchPx?: number;
}) {
	const { notchPx = 1 } = options;
	let logging = false;
	let steps: AgentStep[] = [];
	let target: AgentStepsTarget | undefined;
	let nextTarget: AgentStepsTarget | undefined;
	/** Steps on a place that isn't known, because the recorded area isn't. */
	let unplaced = new Set<string>();
	/** Changes with every take, so a slow action never lands in the next one. */
	let take = 0;
	/** A finished take whose video is still being written. */
	let finished: { file: AgentStepsFile; unplaced: Set<string> } | undefined;

	const add = (step: AgentStep) => {
		if (steps.length < MAX_LOGGED_STEPS) steps.push(step);
	};
	/** Asks the recorder. Steps must never get in the way of a recording. */
	const ask = <T>(question?: () => T): T | undefined => {
		try {
			return question?.();
		} catch (error) {
			console.warn("Could not look up what is being recorded:", error);
			return undefined;
		}
	};
	const now = () => Math.max(0, Math.round(options.elapsedMs()));
	/** A window keeps the size that it had first; a step may change it later. */
	const noteSize = (area: TextBox | null | undefined) => {
		if (target && area && !target.size) target = { ...target, size: sizeOf(area) };
	};

	const recorder: StepRecorder = {
		async record(action, note, work) {
			const draft: StepDraft = {};
			if (!logging) return work(draft, () => undefined);
			const current = take;
			let startMs = now();
			// Taken before the action, which may move or close the window.
			let area = options.area();
			// An action that fails throws here and is not logged: a replay should
			// not repeat it, and its time counts as a pause.
			const result = await work(draft, () => {
				startMs = now();
				area = options.area();
			});
			// The take can end during an action; the clock has stopped by then.
			if (!logging || take !== current) return result;
			const { id = newStepId(), at, to, box, near, text, secret, dx, dy, ...rest } = draft;
			const atPoint = at && pointIn(area, at);
			const toPoint = to && pointIn(area, to);
			const labelBox = box && boxIn(area, box);
			const nearBox = near && boxIn(area, near.box);
			if (at && !area) unplaced.add(id);
			noteSize(area);
			add({
				id,
				action,
				startMs,
				endMs: Math.max(startMs, now()),
				...(note?.trim() ? { note: note.trim() } : {}),
				...rest,
				...(dx === undefined ? {} : { dx: dx * notchPx }),
				...(dy === undefined ? {} : { dy: dy * notchPx }),
				...(atPoint ? { at: atPoint } : {}),
				...(toPoint ? { to: toPoint } : {}),
				...(labelBox ? { box: labelBox } : {}),
				...(nearBox ? { near: { text: near.text, box: nearBox } } : {}),
				...(secret ? { secret: true } : text !== undefined ? { text } : {}),
			});
			return result;
		},
		chapter(title, id = newStepId()) {
			if (!logging) return false;
			const at = now();
			add({ id, action: "chapter", startMs: at, endMs: at, note: title.trim() });
			return true;
		},
		setTarget(next) {
			nextTarget = next;
		},
		isLogging: () => logging,
		current: () => ({
			version: AGENT_STEPS_VERSION,
			...(target ? { target } : {}),
			steps: [...steps],
		}),
	};

	const end = () => {
		if (!logging) return;
		// Some shares are only known once they have started.
		target ??= ask(options.source);
		noteSize(ask(options.area));
		logging = false;
		finished = { file: recorder.current(), unplaced };
	};

	return {
		...recorder,
		/** A recording started. */
		begin() {
			take++;
			steps = [];
			unplaced = new Set();
			// The recorder knows better than the agent what was picked in the end.
			target = ask(options.source) ?? nextTarget;
			nextTarget = undefined;
			logging = true;
		},
		/** The recording stopped; its steps wait for the finished video. */
		end,
		/**
		 * Saves the finished take's steps next to its video, once. The pointer's
		 * file has to be there already. Native recorders finish the video before
		 * the recording is marked as stopped, and say so with `nativeStop`: their
		 * video is the running take's, so a take that ended earlier without being
		 * saved, as when it was cancelled, never lands beside it. Otherwise the
		 * video is the take that ended last, even when the next one has started.
		 */
		async save(videoPath: string, { nativeStop }: { nativeStop?: boolean } = {}) {
			if (nativeStop ? logging : !finished) end();
			const saved = finished;
			finished = undefined;
			if (!saved) return;
			const { file } = saved;
			const cursor = (await options.cursor?.(videoPath)) ?? [];
			const isLogged = file.steps.length > 0;
			const steps = isLogged
				? addPressTimes(placeSteps(file.steps, saved.unplaced, cursor), cursor)
				: stepsFromCursor(cursor);
			if (steps.length)
				await writeStepsFile(videoPath, {
					...file,
					steps,
					...(isLogged ? {} : { clicksOnly: true }),
				});
		},
	};
}

/** Which times the lines have. */
function explainTimes(steps: readonly AgentStep[], edited: EditedSteps | null | undefined) {
	if (edited === undefined) return "";
	if (!edited)
		return "Times are in the recording, because the editor doesn't show this recording.";
	const isCut = steps.some(({ id }) => !edited.shown[id]);
	return [
		"Times are in the edited video.",
		...(isCut ? ['What says "cut" isn\'t in it.'] : []),
		...(edited.isPreparing
			? ["Showrun still cuts out waiting time, so call this again before you use them."]
			: []),
	].join(" ");
}

/**
 * The log as text for an agent, one line per step. With what the editor says
 * about them, the times are those of the edited video. Null means that the
 * editor doesn't show this recording.
 */
export function describeSteps(file: AgentStepsFile, edited?: EditedSteps | null): string {
	if (!file.steps.length) return "No steps were logged.";
	const percent = (point?: AgentStepPoint) =>
		point ? ` at ${Math.round(point.cx * 100)}%, ${Math.round(point.cy * 100)}%` : "";
	const lines = file.steps.map((step) => {
		const startMs = edited ? edited.shown[step.id]?.startMs : step.startMs;
		const time =
			startMs === undefined ? "   cut" : `${(startMs / 1000).toFixed(2).padStart(6)}s`;
		const what = {
			chapter: () => `== ${step.note}`,
			move: () => `move${percent(step.at)}`,
			click: () =>
				`${step.button === "left" ? "" : `${step.button} `}click${(step.count ?? 1) > 1 ? ` ×${step.count}` : ""}${step.label ? ` "${step.label}"` : ""}${percent(step.at)}`,
			drag: () => `drag${percent(step.at)} to${percent(step.to)}`,
			scroll: () => `scroll dx=${step.dx ?? 0} dy=${step.dy ?? 0}${percent(step.at)}`,
			type: () => (step.secret ? "type (private text)" : `type ${JSON.stringify(step.text)}`),
			keys: () => `press ${step.keys}`,
			wait: () => `wait ${step.endMs - step.startMs} ms`,
			focus_window: () => `focus "${step.window?.title ?? "a window"}"`,
			select: () => `choose "${step.value ?? ""}"${percent(step.at)}`,
			navigate: () => `open ${step.value ?? "a page"}`,
		}[step.action]();
		return `${time} ${what}${step.action !== "chapter" && step.note ? ` (${step.note})` : ""}`;
	});
	const { target } = file;
	const recorded = {
		screen: () => `screen ${target?.kind === "screen" ? target.name : ""}`,
		window: () => `window "${target?.kind === "window" ? target.title : ""}"`,
		web: () => `web page ${target?.kind === "web" ? target.url : ""}`,
	};
	const heading = [
		...(target ? [`Recorded ${recorded[target.kind]()}. Positions are fractions of it.`] : []),
		explainTimes(file.steps, edited),
	].filter(Boolean);
	return [...(heading.length ? [heading.join(" ")] : []), ...lines].join("\n");
}
