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
	/** Showrun can draw the pointer itself, so the system's one stays out of the picture. */
	drawsPointer: boolean;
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

/** For the preload script and the main process. */
export type LiveCommand = { do: "setup" } | { do: "followPointer"; share: LiveShare };

export type LiveApi = {
	setup(): Promise<LiveSetup>;
	/** From now on `onPoints` tells about the pointer. False when this computer doesn't say. */
	followPointer(share: LiveShare): Promise<boolean>;
	onPoints(callback: (points: LivePoint[]) => void): () => void;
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
