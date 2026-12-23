/**
 * What an agent did during a take, saved next to the video as
 * `<video>.steps.json`. Times are on the video's own clock, so pauses in the
 * recording are already left out.
 */
export const AGENT_STEPS_VERSION = 1;

export type AgentStepAction =
	| "chapter"
	| "move"
	| "click"
	| "drag"
	| "scroll"
	| "type"
	| "keys"
	| "wait"
	| "focus_window";

/** A place in the recording as fractions of its width and height. */
export type AgentStepPoint = { cx: number; cy: number };

export type AgentStep = {
	action: AgentStepAction;
	startMs: number;
	endMs: number;
	/** What the step does, in the agent's words. A chapter's title. */
	note?: string;
	/** Missing when the point was outside what was recorded. */
	at?: AgentStepPoint;
	to?: AgentStepPoint;
	/** The visible label that was clicked. */
	label?: string;
	button?: "left" | "right" | "middle";
	count?: number;
	dx?: number;
	dy?: number;
	text?: string;
	/** The text was private: it was typed but not saved. */
	secret?: boolean;
	keys?: string;
	window?: { title: string; app?: string };
};

/** What the agent chose to record. */
export type AgentStepsTarget =
	| { kind: "screen"; name: string }
	| { kind: "window"; title: string; app?: string };

export type AgentStepsFile = {
	version: typeof AGENT_STEPS_VERSION;
	target?: AgentStepsTarget;
	steps: AgentStep[];
};

export function agentStepsPath(videoPath: string) {
	return `${videoPath}.steps.json`;
}
