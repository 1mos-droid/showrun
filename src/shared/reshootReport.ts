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
	text: string;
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

/** Checks a saved report, leaving out what makes no sense. */
export function readReshootReport(value: unknown): ReshootReport | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const { from, notes, lengthMs } = value as Record<string, unknown>;
	const length = (lengthMs ?? {}) as Record<string, unknown>;
	const ms = (number: unknown) =>
		typeof number === "number" && Number.isFinite(number) ? Math.max(0, number) : 0;
	if (!Array.isArray(notes)) return undefined;
	return {
		...(typeof from === "string" ? { from } : {}),
		notes: notes.flatMap((note): ReshootNote[] => {
			if (typeof note !== "object" || note === null) return [];
			const { about, text, check, atMs } = note as Record<string, unknown>;
			const topic = RESHOOT_TOPICS.find((known) => known === about);
			if (!topic || typeof text !== "string") return [];
			return [
				{
					about: topic,
					text,
					...(check === true ? { check: true as const } : {}),
					...(typeof atMs === "number" ? { atMs: ms(atMs) } : {}),
				},
			];
		}),
		lengthMs: { before: ms(length.before), after: ms(length.after) },
	};
}
