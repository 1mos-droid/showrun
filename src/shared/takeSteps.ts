import type {
	AgentStep,
	AgentStepPoint,
	AgentStepsFile,
	PlannedStep,
	StepTarget,
} from "./agentSteps";
import type { ReshootReport } from "./reshootReport";

/** What someone changed about a take's steps. What is left out stays as it is. */
export type TakeStepsChange = {
	/** What the next take does. Null for the same as this one. */
	next?: PlannedStep[] | null;
	/** What steps show, in the person's words, by the step's id. An empty text takes it out. */
	notes?: Record<string, string>;
	/** All chapters of this take. They are only words, so they can still change. */
	chapters?: { id: string; note: string; startMs: number }[];
	/** The report without what was looked at. */
	reshot?: ReshootReport;
};

/** Parts of a recording, on its own clock. */
export type StillParts = NonNullable<AgentStepsFile["still"]>;

/** The steps of a take for the editor. A video that nothing is known about gives null. */
export type TakeStepsApi = {
	/** What is known right away. */
	load(videoPath: string): Promise<AgentStepsFile | null>;
	/** The same with what each step was on. The first time that reads the whole video. */
	read(videoPath: string): Promise<AgentStepsFile | null>;
	/** When nothing moved and nothing was heard. The first time that reads the video, too. */
	still(videoPath: string): Promise<StillParts>;
	change(videoPath: string, change: TakeStepsChange): Promise<AgentStepsFile>;
	/** How the take looked at a moment, as a data URL. */
	picture(videoPath: string, ms: number, width?: number): Promise<string>;
	/** What the label at a place says at a moment. */
	label(videoPath: string, ms: number, at: AgentStepPoint): Promise<StepTarget>;
};

/** What the editor asks the main process. */
export type TakeStepsCommand = { videoPath: string } & (
	| { do: "load" }
	| { do: "read" }
	| { do: "still" }
	| { do: "change"; change: TakeStepsChange }
	| { do: "picture"; ms: number; width?: number }
	| { do: "label"; ms: number; at: AgentStepPoint }
);

function withNote<T extends PlannedStep>(step: T, notes: Record<string, string>): T {
	const text = notes[step.id]?.trim();
	if (text === undefined) return step;
	const { note: _, ...others } = step;
	return { ...others, ...(text ? { note: text } : {}) } as T;
}

/** A take's steps after a change. What the steps of this take did stays as it was. */
export function applyStepsChange(
	{ next: planned, ...file }: AgentStepsFile,
	{ next, notes = {}, chapters, reshot }: TakeStepsChange,
): AgentStepsFile {
	const plan = next === undefined ? planned : (next ?? undefined);
	const marks = chapters?.map(
		({ id, note, startMs }): AgentStep => ({
			id,
			action: "chapter",
			note,
			startMs,
			endMs: startMs,
		}),
	);
	const steps = marks
		? // A chapter comes before the step that starts together with it.
			[...marks, ...file.steps.filter(({ action }) => action !== "chapter")].sort(
				(a, b) => a.startMs - b.startMs,
			)
		: file.steps;
	return {
		...file,
		steps: steps.map((step) => withNote(step, notes)),
		...(plan ? { next: plan.map((step) => withNote(step, notes)) } : {}),
		...(reshot ? { reshot } : {}),
	};
}
