import { afterEach, expect, it, vi } from "vitest";

const track = vi.hoisted(() => vi.fn());
vi.mock("./hyprlandShare", () => ({
	trackHyprlandShare: track,
	identifyWindowShareFromFrame: vi.fn(),
}));

import {
	clearPortalPicker,
	portalShare,
	portalShareRect,
	setIsCursorCaptureActive,
	setPortalShare,
	setSelectedSource,
} from "../state";
import {
	adoptWindowShareFromFrame,
	startPortalShareTracking,
	stopPortalShareTracking,
} from "./portalShareTracking";

afterEach(() => {
	stopPortalShareTracking();
	clearPortalPicker();
	setIsCursorCaptureActive(false);
	setSelectedSource(null);
	track.mockReset();
});

it("keeps the share's rectangle current while recording and clears it after", () => {
	const stop = vi.fn();
	track.mockImplementation((_share, onRect) => {
		onRect({ x: 1, y: 2, width: 3, height: 4 });
		return stop;
	});
	setPortalShare({ kind: "window", address: "0x1" });
	startPortalShareTracking();
	expect(portalShareRect).toEqual({ x: 1, y: 2, width: 3, height: 4 });
	stopPortalShareTracking();
	expect(stop).toHaveBeenCalledOnce();
	expect(portalShareRect).toBeNull();
});

it("adopts a window found from the first frame, but not after the recording ended", async () => {
	track.mockReturnValue(() => undefined);
	setSelectedSource({ id: "screen:linux-portal", name: "Portal" });
	setIsCursorCaptureActive(true);
	const found = vi.fn();
	const window = { kind: "window", address: "0x2" } as const;
	adoptWindowShareFromFrame({ width: 800, height: 600 }, found, async () => window);
	await vi.waitFor(() => expect(found).toHaveBeenCalledWith(window));
	expect(portalShare).toEqual(window);
	expect(track).toHaveBeenCalledOnce();

	clearPortalPicker();
	let resolve: (share: typeof window) => void = () => undefined;
	adoptWindowShareFromFrame(
		{ width: 800, height: 600 },
		found,
		() =>
			new Promise((done) => {
				resolve = done;
			}),
	);
	stopPortalShareTracking();
	resolve(window);
	await new Promise((done) => setTimeout(done, 0));
	expect(portalShare).toBeNull();
	expect(found).toHaveBeenCalledOnce();
});

it("leaves a known share alone", () => {
	setPortalShare({ kind: "screen", monitor: "DP-1" });
	const identify = vi.fn();
	adoptWindowShareFromFrame({ width: 1, height: 1 }, vi.fn(), identify);
	expect(identify).not.toHaveBeenCalled();
});
