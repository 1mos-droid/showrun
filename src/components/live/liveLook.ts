import {
	getPaddingPreference,
	loadEditorPreferences,
} from "@/components/video-editor/editorPreferences";
import { isWindowsWindowRecording } from "@/components/video-editor/projectPersistenceUtils";
import { type CaptureSourceKind, DEFAULT_CROP_REGION } from "@/components/video-editor/types";
import { DESKTOP_WALLPAPER, getDesktopWallpaperPath } from "@/lib/desktopWallpaper";
import type { FrameRenderConfig } from "@/lib/exporter/modernFrameTypes";
import { DEFAULT_WALLPAPER_PATH } from "@/lib/wallpapers";
import { LIVE_SIZE } from "@/shared/live";

export type LiveLook = Omit<FrameRenderConfig, "videoWidth" | "videoHeight"> & {
	/** The pointer stays an arrow, whatever it is over. */
	alwaysUsePointerCursor: boolean;
	zoomInDurationMs: number;
	zoomOutDurationMs: number;
	/** A click brings the camera closer, and not only the shortcut. */
	zoomsOnClick: boolean;
};

/** The look that a new recording would get in the editor. */
export async function loadLiveLook(kind: CaptureSourceKind | null): Promise<LiveLook> {
	const preferences = loadEditorPreferences();
	const { width, height } = LIVE_SIZE;
	const idleHide = preferences.cursorIdleHide;
	return {
		...preferences,
		webcam: undefined,
		width,
		height,
		previewWidth: width,
		previewHeight: height,
		wallpaper:
			preferences.wallpaper === DESKTOP_WALLPAPER
				? ((await getDesktopWallpaperPath()) ?? DEFAULT_WALLPAPER_PATH)
				: preferences.wallpaper,
		showShadow: preferences.shadowIntensity > 0,
		padding: getPaddingPreference(preferences, kind),
		borderRadius: isWindowsWindowRecording(kind)
			? preferences.windowBorderRadius
			: preferences.borderRadius,
		cropRegion: DEFAULT_CROP_REGION,
		// How the editor opens a recording: it has these two for a project only.
		zoomSmoothness: 0.5,
		zoomClassicMode: false,
		// A recording knows how long a rest will be, and lets the pointer fade away
		// early in it. Here it can only fade once it has rested that long.
		cursorIdleHide: { ...idleHide, fadeDelayMs: idleHide.idleThresholdMs },
		zoomRegions: [],
		// Who doesn't want zooms in a new recording doesn't want them here either.
		zoomsOnClick: preferences.autoApplyFreshRecordingAutoZooms,
		annotationRegions: [],
		// Without a graphics card, this saves most of the work.
		reuseUnchangedFrames: true,
		// Some computers that have WebGPU fail to draw with it.
		forceWebgl: true,
	};
}
