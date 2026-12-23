import type { AgentStep } from "../../../shared/agentSteps";

// What a person should know about the new video, in plain words.

export type ReshootNote = {
	about:
		| "steps"
		| "cut"
		| "zoom"
		| "note"
		| "blur"
		| "caption"
		| "sound"
		| "voice"
		| "webcam"
		| "crop";
	text: string;
	/** Worth a look before the video goes out. */
	check?: true;
	/** Where to look in the new video. */
	atMs?: number;
};

export type ReshootReport = {
	/** What there is to look at comes first. */
	notes: ReshootNote[];
	/** How long the finished video was, and is now. */
	lengthMs: { before: number; after: number };
};

const DONE: Record<AgentStep["action"], string> = {
	chapter: "the chapter",
	move: "the pointer move",
	click: "the click",
	drag: "the drag",
	scroll: "the scrolling",
	type: "the typing",
	keys: "the key press",
	wait: "the wait",
	focus_window: "the window change",
	select: "the choice",
	navigate: "the page change",
};

/** Long texts are cut short, so that the report stays readable. */
export function quote(text: string, length = 40): string {
	const plain = text.replace(/\s+/g, " ").trim();
	return `“${plain.length > length ? `${plain.slice(0, length - 1).trimEnd()}…` : plain}”`;
}

/** What to call a step in a sentence, like: the click on “Save”. */
export function nameOf(step: AgentStep): string {
	const done = DONE[step.action];
	if (step.label) return `${done} on ${quote(step.label)}`;
	if (step.action === "keys" && step.keys) return `${done} ${step.keys}`;
	if (step.action === "type" && step.text && !step.secret)
		return `${done} of ${quote(step.text)}`;
	if (step.action === "focus_window" && step.window)
		return `${done} to ${quote(step.window.title)}`;
	return step.note ? `${done} (${quote(step.note)})` : done;
}

export const count = (number: number, one: string, many = `${one}s`) =>
	`${number} ${number === 1 ? one : many}`;

export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** The first letter as a capital, for the start of a sentence. */
export const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
