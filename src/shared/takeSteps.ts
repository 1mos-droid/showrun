import type { AgentStepsFile, PlannedStep } from "./agentSteps";
import type { ReshootReport } from "./reshootReport";

/** What someone changed about a take's steps. What is left out stays as it is. */
export type TakeStepsChange = {
	/** What the next take does. Null for the same as this one. */
	next?: PlannedStep[] | null;
	/** The report without what was looked at. */
	reshot?: ReshootReport;
};

/** The steps of a take for the editor. A video that nothing is known about gives null. */
export type TakeStepsApi = {
	/** What is known right away. */
	load(videoPath: string): Promise<AgentStepsFile | null>;
	/** The same with what each step was on. The first time that reads the whole video. */
	read(videoPath: string): Promise<AgentStepsFile | null>;
	change(videoPath: string, change: TakeStepsChange): Promise<AgentStepsFile>;
	/** How the take looked at a moment, as a data URL. */
	picture(videoPath: string, ms: number, width?: number): Promise<string>;
};

/** What the editor asks the main process. */
export type TakeStepsCommand = { videoPath: string } & (
	| { do: "load" }
	| { do: "read" }
	| { do: "change"; change: TakeStepsChange }
	| { do: "picture"; ms: number; width?: number }
);
