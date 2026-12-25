import { BrowserWindow, screen } from "electron";
import { LIVE_SIZE } from "../../src/shared/live";
import { openPage, PAGE_PREFERENCES } from "../windowPage";

/** What calls and streaming programs call it in their list of windows. */
export const LIVE_TITLE = "Showrun Live";

const MARGIN = 80;

/**
 * The window that a call or a stream shares. It is as large as the picture when
 * the screen has room for that, because people see it at the size it has.
 */
export function createLiveWindow() {
	const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
	const fits = Math.min(
		1,
		(workArea.width - MARGIN) / LIVE_SIZE.width,
		(workArea.height - MARGIN) / LIVE_SIZE.height,
	);
	const window = new BrowserWindow({
		width: Math.round(LIVE_SIZE.width * fits),
		height: Math.round(LIVE_SIZE.height * fits),
		minWidth: 480,
		minHeight: 270,
		center: true,
		// A title bar, or round corners, would be in what the others see.
		frame: false,
		roundedCorners: false,
		hasShadow: false,
		backgroundColor: "#0b0b0d",
		title: LIVE_TITLE,
		show: false,
		webPreferences: {
			...PAGE_PREFERENCES,
			// It goes on when another window covers it, or when it is somewhere else.
			backgroundThrottling: false,
		},
	});
	window.setAspectRatio(LIVE_SIZE.width / LIVE_SIZE.height);
	// The page's own title would replace the one that people look for.
	window.on("page-title-updated", (event) => event.preventDefault());
	void openPage(window, "live");
	return window;
}
