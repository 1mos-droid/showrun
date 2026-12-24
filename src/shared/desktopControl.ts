/** What the Connect agents screen shows about desktop control. */
export type DesktopControlStatus = {
	/** Desktop control works in this session. */
	supported: boolean;
	desktop: "hyprland" | "windows" | "macos" | "x11" | "wayland" | "other";
	/** Why it cannot be turned on here, when it cannot. */
	unsupported?: string;
	/** The switch is on, or the start-up variable turns it on. */
	enabled: boolean;
	running: boolean;
	/** SHOWRUN_AGENT_CONTROL turns it on, so the switch cannot turn it off. */
	forced: boolean;
	/** An agent has a hidden screen open. */
	hasHiddenScreen?: true;
	/** Programs it needs that are not installed. */
	missing: string[];
	/** For apps that connect themselves, such as LM Studio with a local model. */
	local?: { liteUrl: string; lmStudio: string };
	error?: string;
};
