import type { AgentStep } from "../../src/shared/agentSteps";
import { inline } from "../script/writeScript";
import type { Demo } from "./planFilm";

// Writes a first version of a film from a demo's steps, for someone to change.
// It takes its words from the notes of the demo, and makes none up.

/** More would make a film of a product into a lesson. */
const MOST_STEPS = 4;
const MOST_WORDS = 7;

const plain = (note: string) => note.trim().replace(/[.!]+$/, "");
const isShort = (text: string) => text.split(/\s+/).length <= MOST_WORDS;
/** What was clicked is read from the picture, and sometimes that is only noise. */
const isLabel = (label: string | undefined): label is string =>
	Boolean(
		label &&
			/^[\p{L}\p{N}][\p{L}\p{N} .…&+/’'-]{1,40}$/u.test(label) &&
			/\p{L}{2}/u.test(label),
	);

/** The steps worth a close look: those with a note first, in the order they happened. */
export function stepsToShow(steps: readonly AgentStep[]): AgentStep[] {
	const fitting = steps.filter((step) =>
		step.action === "click"
			? isLabel(step.label) && Boolean(step.box ?? step.at)
			: step.action === "type" && !step.secret && Boolean(step.text && step.typedAt),
	);
	const wanted = [...fitting].sort(
		(one, other) => Number(Boolean(other.note)) - Number(Boolean(one.note)),
	);
	const chosen = new Set(wanted.slice(0, MOST_STEPS));
	return fitting.filter((step) => chosen.has(step));
}

export function draftFilm({ file, steps }: Pick<Demo, "file" | "steps">): string {
	const name = file.replace(/^.*\//, "").replace(/\.[^.]+$/, "");
	const chapter = steps.find(({ action, note }) => action === "chapter" && note)?.note;
	const shown = stepsToShow(steps);
	const lines = [
		"# A launch film. Change anything, then make it with: showrun film THIS-FILE film.mp4",
		"# To look at every scene first: showrun film THIS-FILE film.png",
		`demo: ${inline(file)}`,
		"",
		"scenes:",
		"  # People decide in the first seconds. Say what is hard without your app.",
		`  - say: ${inline(plain(chapter ?? name))}`,
		"  # The whole app. Words between *asterisks* get the accent colour.",
		"  - show: start",
		`    text: ${inline(`Meet *${name}*.`)}`,
	];
	if (shown.length) lines.push("  # One promise for each. A few words are enough.");
	for (const step of shown) {
		const isClick = step.action === "click";
		lines.push(
			`  - ${isClick ? "click" : "type"}: ${inline((isClick ? step.label : step.text) ?? "")}`,
		);
		const note = step.note && plain(step.note);
		if (note && isShort(note)) lines.push(`    text: ${inline(note)}`);
	}
	lines.push(
		"  - show: end",
		"  # One thing to do next. An icon can stand beside the name: icon: icon.png",
		`  - end: ${inline(name)}`,
		"    # line: What it is, in a few words",
		"    # link: example.com",
		"",
	);
	return lines.join("\n");
}
