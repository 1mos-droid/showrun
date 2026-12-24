import { type ReshootReport, readReshootReport } from "./reshootReport";

/**
 * What happened during a take, saved next to the video as `<video>.steps.json`:
 * by an agent as it worked, or read afterwards from the clicks of a take you
 * recorded yourself. Times are on the video's own clock, so pauses in the
 * recording are already left out. It is what lets a demo be shot again.
 */
export const AGENT_STEPS_VERSION = 2;

export const AGENT_STEP_ACTIONS = [
	"chapter",
	"move",
	"click",
	"drag",
	"scroll",
	"type",
	"keys",
	"wait",
	"focus_window",
	// Web demos only.
	"select",
	"navigate",
] as const;

export type AgentStepAction = (typeof AGENT_STEP_ACTIONS)[number];

/** A place in the recording as fractions of its width and height. */
export type AgentStepPoint = { cx: number; cy: number };

/** A rectangle in the recording, from its top left, as fractions of its width and height. */
export type AgentStepBox = { x: number; y: number; width: number; height: number };

export type AgentStep = {
	/** Stays the same when a demo is shot again, so that edits can follow their step. */
	id: string;
	action: AgentStepAction;
	startMs: number;
	endMs: number;
	/** When the mouse button went down, for a click or a drag. */
	pressMs?: number;
	/** What the step does, in the agent's words. A chapter's title. */
	note?: string;
	/** Missing when the point was outside what was recorded. */
	at?: AgentStepPoint;
	to?: AgentStepPoint;
	/** The visible label that was clicked. */
	label?: string;
	/** Around that label. */
	box?: AgentStepBox;
	/** Text beside it, like the name of a row. It tells its "Open" from the others. */
	near?: { text: string; box: AgentStepBox };
	/** Around the text that was typed, where it showed up. */
	typedAt?: AgentStepBox;
	button?: "left" | "right" | "middle";
	count?: number;
	dx?: number;
	dy?: number;
	text?: string;
	/** The text was private: it was typed but not saved. */
	secret?: boolean;
	keys?: string;
	window?: { title: string; app?: string };
	/** Web demos: the page's elements, and the chosen option or opened path. */
	selector?: string;
	toSelector?: string;
	value?: string;
};

/** What a step was on, as the screen showed it. */
export type StepTarget = Pick<AgentStep, "label" | "box" | "near">;
/** What only the video tells about a step. */
export type StepFindings = StepTarget & Pick<AgentStep, "typedAt">;

/** Steps on something whose name isn't known yet. */
export const lacksTarget = (step: AgentStep) =>
	Boolean(step.at) &&
	!step.label &&
	!step.near &&
	(step.action === "click" || step.action === "drag" || step.action === "move");

/** Typing goes to whatever has the focus, so where that is isn't known. */
export const lacksTypedPlace = (step: AgentStep) =>
	step.action === "type" && !step.at && !step.typedAt;

/** Whether looking at the video can tell more about these steps. */
export const areUnread = ({ labelsRead, steps }: AgentStepsFile) =>
	!labelsRead && steps.some((step) => lacksTarget(step) || lacksTypedPlace(step));

/** A step of the next take. It has no times yet, except how long a wait lasts. */
export type PlannedStep = Omit<AgentStep, "startMs" | "endMs" | "pressMs" | "typedAt"> & {
	durationMs?: number;
	/** When this take shows what the step is on, if someone pointed at that in a picture. */
	seenMs?: number;
	/** Text beside it, for a step that was written down and never done, so that where isn't known. */
	nearText?: string;
};

/** What was recorded. */
export type AgentStepsTarget = (
	| {
			kind: "screen";
			name: string;
			/** The part of it that was recorded, from its top left, in points. */
			area?: { x: number; y: number; width: number; height: number };
	  }
	| { kind: "window"; title: string; app?: string }
	/** `device`: the built-in phone it was shown on, used by touch. */
	| { kind: "web"; url: string; device?: string }
) & {
	/** Its size on the desktop, to notice a window that has another size now. */
	size?: { width: number; height: number };
};

export type AgentStepsFile = {
	version: typeof AGENT_STEPS_VERSION;
	target?: AgentStepsTarget;
	/** What happened. Edits lean on these times, so they never change. */
	steps: AgentStep[];
	/** What the next take does, once someone has changed it. */
	next?: PlannedStep[];
	/** What was missing from the log was looked up in the video. */
	labelsRead?: true;
	/** Read from the clicks of a take you recorded yourself. What else happened isn't known. */
	clicksOnly?: true;
	/** When nothing moved and nothing was heard, looked up in the video. */
	still?: { startMs: number; endMs: number }[];
	/** This take was shot again: how the edits of the last one were taken over. */
	reshot?: ReshootReport;
};

export function agentStepsPath(videoPath: string) {
	return `${videoPath}.steps.json`;
}

export function newStepId() {
	return Math.random().toString(36).slice(2, 10).padEnd(8, "0");
}

/** What the next take does: the changed plan, or else the same again. */
export function planNextTake(file: AgentStepsFile): PlannedStep[] {
	return (
		file.next ??
		file.steps.map(({ startMs, endMs, pressMs: _, typedAt: __, ...step }) =>
			step.action === "wait" ? { ...step, durationMs: endMs - startMs } : step,
		)
	);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value);
const isText = (value: unknown): value is string => typeof value === "string";
const fraction = (value: number) => Math.min(1, Math.max(0, value));

/** A place in the recording, if that is what it is. */
export function readPoint(value: unknown): AgentStepPoint | undefined {
	return isRecord(value) && isNumber(value.cx) && isNumber(value.cy)
		? { cx: fraction(value.cx), cy: fraction(value.cy) }
		: undefined;
}

function readBox(value: unknown): AgentStepBox | undefined {
	if (!isRecord(value)) return undefined;
	const { x, y, width, height } = value;
	if (!isNumber(x) || !isNumber(y) || !isNumber(width) || !isNumber(height)) return undefined;
	/** The part of a side that is inside the recording. */
	const inside = (start: number, size: number) =>
		Math.min(size + Math.min(0, start), 1 - fraction(start));
	const box = {
		x: fraction(x),
		y: fraction(y),
		width: inside(x, width),
		height: inside(y, height),
	};
	return box.width > 0 && box.height > 0 ? box : undefined;
}

function readNear(value: unknown): AgentStep["near"] {
	if (!isRecord(value) || !isText(value.text)) return undefined;
	const box = readBox(value.box);
	return box && { text: value.text, box };
}

function readWindow(value: unknown): AgentStep["window"] {
	if (!isRecord(value) || !isText(value.title)) return undefined;
	return { title: value.title, ...(isText(value.app) ? { app: value.app } : {}) };
}

/** Everything a step says except when it happened, leaving out what makes no sense. */
function readPlannedStep(value: unknown, fallbackId: () => string): PlannedStep | null {
	if (!isRecord(value)) return null;
	const action = AGENT_STEP_ACTIONS.find((known) => known === value.action);
	if (!action) return null;
	const step: PlannedStep = {
		id: isText(value.id) && value.id ? value.id : fallbackId(),
		action,
	};
	for (const key of [
		"note",
		"label",
		"text",
		"keys",
		"selector",
		"toSelector",
		"value",
	] as const) {
		const text = value[key];
		if (isText(text)) step[key] = text;
	}
	for (const key of ["count", "dx", "dy", "durationMs", "seenMs"] as const) {
		const number = value[key];
		if (isNumber(number)) step[key] = number;
	}
	const button = (["left", "right", "middle"] as const).find((known) => known === value.button);
	if (button) step.button = button;
	if (value.secret === true) {
		step.secret = true;
		delete step.text;
	}
	const at = readPoint(value.at);
	const to = readPoint(value.to);
	const box = readBox(value.box);
	const near = readNear(value.near);
	const window = readWindow(value.window);
	if (at) step.at = at;
	if (to) step.to = to;
	if (box) step.box = box;
	if (near) step.near = near;
	if (window) step.window = window;
	return step;
}

function readSize(value: unknown) {
	if (!isRecord(value) || !isNumber(value.width) || !isNumber(value.height)) return undefined;
	const { width, height } = value;
	return width > 0 && height > 0 ? { width, height } : undefined;
}

function readArea(value: unknown) {
	const size = readSize(value);
	return size && isRecord(value) && isNumber(value.x) && isNumber(value.y)
		? { x: value.x, y: value.y, ...size }
		: undefined;
}

function readTarget(value: unknown): AgentStepsTarget | undefined {
	if (!isRecord(value)) return undefined;
	const known = readSize(value.size);
	const size = known ? { size: known } : {};
	const area = readArea(value.area);
	if (value.kind === "screen" && isText(value.name))
		return { kind: "screen", name: value.name, ...(area ? { area } : {}), ...size };
	if (value.kind === "window" && isText(value.title))
		return {
			kind: "window",
			title: value.title,
			...(isText(value.app) ? { app: value.app } : {}),
			...size,
		};
	if (value.kind === "web" && isText(value.url))
		return {
			kind: "web",
			url: value.url,
			...(isText(value.device) ? { device: value.device } : {}),
			...size,
		};
	return undefined;
}

/**
 * Checks a steps file and brings an older one up to date. Null when it isn't
 * one, or comes from a newer Showrun; a step that makes no sense is left out.
 */
export function readAgentSteps(value: unknown): AgentStepsFile | null {
	if (!isRecord(value) || !Array.isArray(value.steps)) return null;
	if (value.version !== 1 && value.version !== AGENT_STEPS_VERSION) return null;
	const used = new Set<string>();
	/** Two steps never share an id, whatever the file says. */
	const unique = <T extends { id: string }>(step: T): T => {
		while (used.has(step.id)) step.id = `${step.id}+`;
		used.add(step.id);
		return step;
	};
	const steps: AgentStep[] = [];
	for (const [index, entry] of value.steps.entries()) {
		if (!isRecord(entry) || !isNumber(entry.startMs)) continue;
		const startMs = Math.max(0, entry.startMs);
		// Version 1 had no ids. These come out the same every time it is read.
		const planned = readPlannedStep(entry, () => `${index + 1}-${startMs}`);
		if (!planned) continue;
		const { durationMs: _, seenMs: __, ...step } = planned;
		const endMs = Math.max(startMs, isNumber(entry.endMs) ? entry.endMs : startMs);
		const press = isNumber(entry.pressMs)
			? { pressMs: Math.min(endMs, Math.max(startMs, entry.pressMs)) }
			: {};
		const typedAt = readBox(entry.typedAt);
		steps.push(unique({ ...step, startMs, endMs, ...press, ...(typedAt ? { typedAt } : {}) }));
	}
	steps.sort((a, b) => a.startMs - b.startMs);
	const target = readTarget(value.target);
	const reshot = readReshootReport(value.reshot, (step) => readPlannedStep(step, newStepId));
	const still = Array.isArray(value.still)
		? value.still.flatMap((part) =>
				isRecord(part) && isNumber(part.startMs) && isNumber(part.endMs)
					? [{ startMs: part.startMs, endMs: part.endMs }]
					: [],
			)
		: undefined;
	used.clear();
	const next = Array.isArray(value.next)
		? value.next.flatMap((entry) => {
				const step = readPlannedStep(entry, newStepId);
				return step ? [unique(step)] : [];
			})
		: undefined;
	return {
		version: AGENT_STEPS_VERSION,
		...(target ? { target } : {}),
		steps,
		...(next ? { next } : {}),
		...(value.labelsRead === true ? { labelsRead: true } : {}),
		...(value.clicksOnly === true ? { clicksOnly: true } : {}),
		...(still ? { still } : {}),
		...(reshot ? { reshot } : {}),
	};
}
