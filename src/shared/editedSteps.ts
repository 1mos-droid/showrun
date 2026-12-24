/** Where the editor's video shows the steps of its take, for the agent that made them. */
export type EditedSteps = {
	/** When it shows each step, by the step's id. Null for those that were cut out. */
	shown: Record<string, { startMs: number; endMs: number } | null>;
	/** The zooms and cuts of a new take are still being made. */
	isPreparing: boolean;
};
