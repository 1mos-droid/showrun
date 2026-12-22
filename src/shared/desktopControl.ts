/** What the Connect agents screen shows about desktop control. */
export type DesktopControlStatus = {
	/** Desktop control works in this session (Linux with Hyprland for now). */
	supported: boolean;
	/** The switch is on, or the start-up variable turns it on. */
	enabled: boolean;
	running: boolean;
	/** SHOWRUN_AGENT_CONTROL turns it on, so the switch cannot turn it off. */
	forced: boolean;
	/** Programs it needs that are not installed. */
	missing: string[];
	/** For apps that connect themselves, such as LM Studio with a local model. */
	local?: { liteUrl: string; lmStudio: string };
	error?: string;
};
