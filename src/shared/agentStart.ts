/** How a take that nobody starts at the recording bar is recorded. */
export type AgentStartOptions = {
	/** Leave the microphone and the camera out, whatever the bar is set to. */
	withoutPerson?: boolean;
	/**
	 * On a screen that nobody sees there is no one to count down for, and what
	 * this computer plays is the person's own.
	 */
	onHiddenScreen?: boolean;
};
