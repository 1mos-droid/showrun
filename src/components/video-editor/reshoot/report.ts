import type { AgentStep } from "../../../shared/agentSteps";
import type { ReshootNote } from "../../../shared/reshootReport";
import { type ReportSentence, sayReshootNote } from "../../../shared/reshootWords";
import { shorten } from "../../../shared/stepWords";

export type { ReshootNote, ReshootReport } from "../../../shared/reshootReport";

type Details = {
	vars?: Record<string, string | number>;
	/** The step that the sentence is about. */
	step?: AgentStep;
	check?: true;
	atMs?: number;
};

/** What a step does, without when and where. */
const inShort = ({ id, action, ...step }: AgentStep) => {
	const { label, text, keys, value, window, button, count, dx, dy, note } = step;
	const known = { label, text, keys, value, window, button, count, dx, dy, note };
	const said = Object.entries(known).filter(([, value]) => value !== undefined);
	return { id, action, ...Object.fromEntries(said) };
};

/** One line of the report. Texts in it are cut short. */
export function reportLine(
	about: ReshootNote["about"],
	key: ReportSentence,
	{ vars, step, check, atMs }: Details = {},
): ReshootNote {
	const short = Object.entries(vars ?? {}).map(([name, value]) => [
		name,
		typeof value === "string" ? shorten(value, 40) : value,
	]);
	const line = {
		key,
		...(vars ? { vars: Object.fromEntries(short) } : {}),
		...(step ? { steps: { step: inShort(step) } } : {}),
	};
	return {
		about,
		text: sayReshootNote({ ...line, text: "" }),
		...line,
		...(check ? { check } : {}),
		...(atMs === undefined ? {} : { atMs }),
	};
}

/** With one digit, like 2.5. */
export const toSeconds = (ms: number) => Math.round(ms / 100) / 10;
