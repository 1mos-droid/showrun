import { sharedRect } from "./BlurLayer";
import { captureForLive } from "./liveCapture";
import type { LiveSession } from "./liveSession";
import { CODE_COLUMNS, CODE_ROWS, readTimeCode } from "./timeCode";

/** Lets the main process see this window as a call does, and how old the picture is there. */
export function offerCheck({ feed }: LiveSession) {
	let ages: (number | null)[] = [];
	const paint = new OffscreenCanvas(CODE_COLUMNS, CODE_ROWS).getContext("2d")!;
	// Without smoothing, each dot is the middle of one field of the time code.
	paint.imageSmoothingEnabled = false;

	function readAge(frame: VideoFrame) {
		const rect = sharedRect(feed);
		if (!rect) return null;
		const scale = frame.displayWidth / window.innerWidth;
		const [left, top, width, height] = [rect.left, rect.top, rect.width, rect.height].map(
			(length) => length * scale,
		);
		paint.drawImage(frame, left, top, width, height, 0, 0, CODE_COLUMNS, CODE_ROWS);
		const { data } = paint.getImageData(0, 0, CODE_COLUMNS, CODE_ROWS);
		return readTimeCode([...data.filter((_, at) => at % 4 === 1)], Date.now());
	}

	window.showrunLiveCheck = {
		async watch(source) {
			const track = (await captureForLive(source, true)) as MediaStreamVideoTrack;
			const { readable } = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 });
			void readable.pipeTo(
				new WritableStream({
					write(frame) {
						ages.push(readAge(frame));
						frame.close();
					},
				}),
			);
		},
		async agesDuring(ms) {
			ages = [];
			await new Promise((resolve) => setTimeout(resolve, ms));
			return ages;
		},
	};
}
