import type { PlannedStep } from "./agentSteps";

// What a person should know about a demo that was shot again, in plain words.
// It is saved with the steps of the new take.

export const RESHOOT_TOPICS = [
	"steps",
	"cut",
	"zoom",
	"note",
	"blur",
	"caption",
	"sound",
	"voice",
	"webcam",
	"crop",
] as const;

export type ReshootNote = {
	about: (typeof RESHOOT_TOPICS)[number];
	/** In English, as agents read it. */
	text: string;
	/** Which sentence that is and what stands in it, to say it in the person's language. */
	key?: string;
	vars?: Record<string, string | number>;
	steps?: Record<string, PlannedStep>;
	/** Worth a look before the video goes out. Gone once someone had that look. */
	check?: true;
	/** Where to look, on the clock of the new recording. */
	atMs?: number;
};

export type ReshootReport = {
	/** The project whose edits were taken over. */
	from?: string;
	/** What there is to look at comes first. */
	notes: ReshootNote[];
	/** How long the finished video was, and is now. */
	lengthMs: { before: number; after: number };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Checks a saved report, leaving out what makes no sense. */
export function readReshootReport(
	value: unknown,
	readStep: (value: unknown) => PlannedStep | null,
): ReshootReport | undefined {
	if (!isRecord(value) || !Array.isArray(value.notes)) return undefined;
	const { from, notes } = value;
	const length = isRecord(value.lengthMs) ? value.lengthMs : {};
	const ms = (number: unknown) =>
		typeof number === "number" && Number.isFinite(number) ? Math.max(0, number) : 0;
	return {
		...(typeof from === "string" ? { from } : {}),
		notes: notes.flatMap((note): ReshootNote[] => {
			if (!isRecord(note)) return [];
			const { about, text, key, check, atMs } = note;
			const topic = RESHOOT_TOPICS.find((known) => known === about);
			if (!topic || typeof text !== "string") return [];
			const vars = Object.entries(isRecord(note.vars) ? note.vars : {}).filter(
				(entry): entry is [string, string | number] =>
					typeof entry[1] === "string" || typeof entry[1] === "number",
			);
			const steps = Object.entries(isRecord(note.steps) ? note.steps : {}).flatMap(
				([name, saved]) => {
					const step = readStep(saved);
					return step ? [[name, step] as const] : [];
				},
			);
			return [
				{
					about: topic,
					text,
					...(typeof key === "string" ? { key } : {}),
					...(vars.length ? { vars: Object.fromEntries(vars) } : {}),
					...(steps.length ? { steps: Object.fromEntries(steps) } : {}),
					...(check === true ? { check: true as const } : {}),
					...(typeof atMs === "number" ? { atMs: ms(atMs) } : {}),
				},
			];
		}),
		lengthMs: { before: ms(length.before), after: ms(length.after) },
	};
}
