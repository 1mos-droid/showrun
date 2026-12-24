// What "Shoot again" has to do with the recording bar: it builds a project around
// the recordings it asked for, and ends when someone closes the bar on it.
// Any other recording opens as a new one.

type Owner = {
	/** The project for a recording that just finished, or null to open the recording. */
	takeOver(videoPath: string | null, problem?: string): Promise<string | null>;
	/** Someone went back to the editor before anything was recorded. */
	leave(): void;
};

let owner: Owner | null = null;

export const recordingHandover = {
	set(next: Owner) {
		owner = next;
	},
	async projectFor(videoPath: string | null, problem?: string): Promise<string | null> {
		try {
			return (await owner?.takeOver(videoPath, problem)) ?? null;
		} catch (error) {
			console.error("Could not build a project for the recording:", error);
			return null;
		}
	},
	leave() {
		owner?.leave();
	},
};
