/** A demo that was saved as files to keep beside an app's code. */
export type SavedDemoScript = {
	/** The script itself, like /code/app/demo.yaml. */
	path: string;
	/** What someone types to play it. */
	command: string;
	/** The variables that hold its private texts. */
	variables: string[];
	/** Nobody said what it records, so that has to be checked. */
	isTargetUnknown: boolean;
};
