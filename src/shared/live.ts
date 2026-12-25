import type { CursorVisualType } from "./cursorVisualTypes";

// Live mode shows a window with Showrun's look while someone works in it. The
// Live window captures, draws and shows it; the main process knows the pointer.

/** What calls and streams show. More only makes the computer slower. */
export const LIVE_SIZE = { width: 1920, height: 1080 };
export const LIVE_FPS = 30;

/** Where the pointer is in what is shared, or what one of its buttons does there. */
export type LivePoint = {
	/** On the computer's clock, in milliseconds. */
	atMs: number;
	/** From 0 to 1, from the left and from the top of what is shared. */
	cx: number;
	cy: number;
	interactionType?:
		| "move"
		| "click"
		| "double-click"
		| "right-click"
		| "middle-click"
		| "mouseup"
		| "manual-zoom";
	mouseButton?: 1 | 2 | 3;
	cursorType?: CursorVisualType;
	/** Only when the pointer comes in or goes out. */
	cursorVisible?: boolean;
};

/** What the Live window needs to know to begin. */
export type LiveSetup = {
	/** The system's pointer stays out of the picture, and Showrun draws a smooth one instead. */
	drawsPointer: boolean;
	/** The system's pointer may be missing in the picture of a window all the same. */
	mayMissPointer: boolean;
	/** Opened by the check of how fast this computer is. */
	isCheck: boolean;
};

/** What the Live window learned about what someone picked in the system's own dialog. */
export type LiveShare = {
	/** The system says that it is a whole screen. */
	isMonitor: boolean;
	/** How large its first picture is, which can tell which screen or window it is. */
	frame: { width: number; height: number };
};

export type LiveOptions = {
	/** The plain recording is kept, and opens in the editor afterwards. */
	savesTake: boolean;
	/** The picture is a little late, so the camera can set off before a click. */
	isForObs: boolean;
	/** Calls and OBS can choose the picture as a camera, on Linux. */
	usesCamera: boolean;
	/** No notifications while live, where Showrun knows how to do that. */
	isQuiet: boolean;
};

/** A camera that shows the picture. */
export type LiveCamera = { name: string; width: number; height: number };

/** What the keyboard can do from anywhere while live mode is on. */
export type LiveKey = "zoom" | "hold";

export type LiveStatus = {
	phase:
		| "off"
		/** Someone chooses what to show. */
		| "choosing"
		/** The Live window is on its way. */
		| "opening"
		/** The Live window shows the picture, but nobody is told to look yet. */
		| "ready"
		| "onAir";
	/** What is shared, if the system says so. */
	sourceName: string;
	/** Counts what was shared, one after the other. */
	shares: number;
	/** What was shared is gone, so there is only the background. */
	isSourceGone: boolean;
	/** The picture stands still, whatever happens in the app. */
	isHeld: boolean;
	/** Someone draws boxes over what nobody may read. Only before going on air: everyone sees it. */
	isBlurring: boolean;
	/** On the computer's clock, in milliseconds. */
	onAirSinceMs: number | null;
	options: LiveOptions;
	/** This computer can have a camera that Showrun feeds. */
	offersCamera: boolean;
	/** The one that shows the picture now. */
	camera: LiveCamera | null;
	/** Notifications of other apps. Unknown where Showrun can't turn them off. */
	notifications: "on" | "off" | "unknown";
	/** A whole screen is shared. The Live window may be on it as well, and notifications. */
	isWholeScreen: boolean;
	/** The keys that work now, as people know them. */
	keys: Partial<Record<LiveKey, string>>;
};

export const LIVE_OFF: LiveStatus = {
	phase: "off",
	sourceName: "",
	shares: 0,
	isSourceGone: false,
	isHeld: false,
	isBlurring: false,
	onAirSinceMs: null,
	options: { savesTake: true, isForObs: false, usesCamera: false, isQuiet: true },
	offersCamera: false,
	camera: null,
	notifications: "unknown",
	isWholeScreen: false,
	keys: {},
};

/** What Home and the recording bar can ask for. */
export type LiveOrder =
	| { do: "status" }
	/** Shows the bar, which has something chosen. */
	| { do: "start" }
	/** Shows what is chosen now, in the Live window. */
	| { do: "share" }
	| { do: "goOnAir" }
	| { do: "hold"; isHeld: boolean }
	| { do: "blur"; isBlurring: boolean }
	| { do: "setOptions"; options: Partial<LiveOptions> }
	| { do: "stop" };

/** What the Live window tells or asks. */
export type LiveReport =
	| { do: "setup" }
	| { do: "followPointer"; share: LiveShare }
	/** The picture is there. */
	| { do: "shown" }
	| { do: "sourceGone" }
	/** Someone zoomed in with the key, which the editor should know too. */
	| { do: "zoomedIn" }
	/** Nobody wants to share anything after all, or it can't be done. */
	| { do: "notShown"; problem?: string }
	/** After Stop: everything is saved, and the Live window can go. */
	| { do: "ended"; opensEditor: boolean; problem?: string };

export type LiveApi = {
	order(order: LiveOrder): Promise<LiveStatus>;
	onStatus(callback: (status: LiveStatus) => void): () => void;
	setup(): Promise<LiveSetup>;
	/** From now on `onPoints` tells about the pointer. False when this computer doesn't say. */
	followPointer(share: LiveShare): Promise<boolean>;
	onPoints(callback: (points: LivePoint[]) => void): () => void;
	report(report: Exclude<LiveReport, { do: "setup" | "followPointer" }>): Promise<void>;
	/** For the camera, as bytes of red, green, blue and one more, dot by dot. */
	showPicture(picture: Uint8Array): void;
};

export type LiveMeasure = {
	picturesPerSecond: number;
	/** Pictures in which the time could be read. */
	readable: number;
	/** How old the pictures are, usually and at worst (one of twenty is older). */
	delayMs: { usual: number | null; slow: number | null };
	drawingMs: { usual: number | null; slow: number | null };
};

/** What the page of the Live window offers while live mode is checked. */
export type LiveCheck = {
	drawing(ms: number, readsTime: boolean): Promise<LiveMeasure>;
	outside(source: ProcessedDesktopSource): Promise<void>;
	watching(ms: number): Promise<LiveMeasure>;
};

declare global {
	interface Window {
		showrunLiveCheck?: LiveCheck;
	}
}
