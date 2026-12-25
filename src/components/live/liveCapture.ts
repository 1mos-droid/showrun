import { LINUX_PORTAL_SOURCE_ID } from "@/hooks/browserScreenCapture";
import { CHROME_MEDIA_SOURCE, TARGET_HEIGHT, TARGET_WIDTH } from "@/hooks/recorderCaptureOptions";
import { resolveBrowserCaptureSource } from "@/hooks/resolveBrowserCaptureSource";
import { LIVE_FPS } from "@/shared/live";

type CaptureDevices = {
	getUserMedia(constraints: unknown): Promise<MediaStream>;
	getDisplayMedia(constraints: unknown): Promise<MediaStream>;
};

/** Pictures of what is shared, without its sound. */
export async function captureForLive(source: ProcessedDesktopSource, hidesPointer: boolean) {
	const devices = navigator.mediaDevices as CaptureDevices;
	const cursor = hidesPointer ? "never" : "always";
	const { id } = await resolveBrowserCaptureSource(source);
	const stream =
		id === LINUX_PORTAL_SOURCE_ID
			? await devices.getDisplayMedia({
					audio: false,
					video: {
						displaySurface: "window",
						// As large as it is: that tells which screen or window it is.
						width: { ideal: TARGET_WIDTH, max: TARGET_WIDTH },
						height: { ideal: TARGET_HEIGHT, max: TARGET_HEIGHT },
						frameRate: { ideal: LIVE_FPS, max: LIVE_FPS },
						cursor,
					},
					selfBrowserSurface: "exclude",
					surfaceSwitching: "exclude",
				})
			: await devices.getUserMedia({
					audio: false,
					video: {
						mandatory: {
							chromeMediaSource: CHROME_MEDIA_SOURCE,
							chromeMediaSourceId: id,
							maxWidth: TARGET_WIDTH,
							maxHeight: TARGET_HEIGHT,
							maxFrameRate: LIVE_FPS,
							googCaptureCursor: !hidesPointer,
						},
						cursor,
					},
				});
	const [track] = stream.getVideoTracks();
	if (!track) throw new Error("There is no picture of what is shared.");
	return track;
}

// More than the picture has, for when it is zoomed in, but no more work than needed.
const MOST = { width: { max: 2560 }, height: { max: 1440 } };

/** Large screens cost a lot of work, and nobody sees the difference in a call. */
export async function limitSize(track: MediaStreamTrack) {
	const { width = 0, height = 0 } = track.getSettings();
	if (width <= MOST.width.max && height <= MOST.height.max) return;
	await track
		.applyConstraints({ ...MOST, frameRate: { max: LIVE_FPS } })
		.catch((error) => console.warn("The live picture stays at its full size:", error));
}
