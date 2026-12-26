import {
	isCursorCaptureActive,
	portalMonitorActive,
	portalShare,
	selectedSource,
	setPortalShare,
	setPortalShareRect,
} from "../state";
import {
	type HyprlandShare,
	identifyWindowShareFromFrame,
	trackHyprlandShare,
} from "./hyprlandShare";

// Keeps the shared window, region or monitor's place on the desktop current
// while a Hyprland portal recording runs, so the cursor maps into it.

let stopTracking: (() => void) | null = null;
let frameLookup = 0;
let onWindowClosed: (() => void) | null = null;

/** Tells when the window that is shared on Hyprland was closed. One listener at a time. */
export function listenToClosedShare(listener: (() => void) | null) {
	onWindowClosed = listener;
}

export function startPortalShareTracking() {
	stopPortalShareTracking();
	const share = portalShare;
	if (!share) return;
	stopTracking = trackHyprlandShare(
		share,
		(rect) => {
			if (portalShare === share) setPortalShareRect(rect);
		},
		() => {
			if (portalShare === share) onWindowClosed?.();
		},
	);
}

export function stopPortalShareTracking() {
	frameLookup++;
	stopTracking?.();
	stopTracking = null;
	setPortalShareRect(null);
}

/**
 * When Showrun's picker did not record the choice, a window share can still
 * be found from its first frame. `onFound` runs once the window is followed.
 */
export function adoptWindowShareFromFrame(
	frame: unknown,
	onFound: (share: HyprlandShare) => void,
	identify: (frame: unknown) => Promise<HyprlandShare | null> = identifyWindowShareFromFrame,
) {
	if (portalShare || portalMonitorActive || frame === undefined) return;
	const lookup = ++frameLookup;
	const source = selectedSource;
	void identify(frame)
		.then((share) => {
			if (
				!share ||
				lookup !== frameLookup ||
				!isCursorCaptureActive ||
				selectedSource !== source ||
				portalShare ||
				portalMonitorActive
			)
				return;
			setPortalShare(share);
			startPortalShareTracking();
			onFound(share);
		})
		.catch(() => undefined);
}
