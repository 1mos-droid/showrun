import type { LiveCheck, LiveMeasure } from "@/shared/live";
import { captureForLive } from "./liveCapture";
import type { LiveSession } from "./liveSession";
import { CODE_COLUMNS, CODE_ROWS, readTimeCode } from "./timeCode";

type Box = { left: number; top: number; right: number; bottom: number };

/** Reads the time code from the part of a picture where it is. */
function createReader() {
	const canvas = document.createElement("canvas");
	const scale = 8;
	canvas.width = CODE_COLUMNS * scale;
	canvas.height = CODE_ROWS * scale;
	const context = canvas.getContext("2d", { willReadFrequently: true });
	return (picture: CanvasImageSource, box: Box) => {
		if (!context) return null;
		const { width, height } = canvas;
		const [w, h] = [box.right - box.left, box.bottom - box.top];
		context.drawImage(picture, box.left, box.top, w, h, 0, 0, width, height);
		const { data } = context.getImageData(0, 0, width, height);
		const brightness = Array.from({ length: CODE_COLUMNS * CODE_ROWS }, (_, index) => {
			const x = ((index % CODE_COLUMNS) + 0.5) * scale;
			const y = (Math.floor(index / CODE_COLUMNS) + 0.5) * scale;
			return data[(y * width + x) * 4 + 1];
		});
		// Only now is the graphics card done with it.
		return readTimeCode(brightness, Date.now());
	};
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class Measurement {
	private readonly startedAt = performance.now();
	private readonly ages: number[] = [];
	private readonly took: number[] = [];
	private pictures = 0;

	add(age: number | null, tookMs?: number) {
		this.pictures++;
		if (tookMs !== undefined) this.took.push(tookMs);
		if (age !== null) this.ages.push(age);
	}

	result(): LiveMeasure {
		const seconds = (performance.now() - this.startedAt) / 1000;
		const at = (values: number[], part: number) => {
			const sorted = [...values].sort((a, b) => a - b);
			return sorted.length ? sorted[Math.floor((sorted.length - 1) * part)] : null;
		};
		return {
			picturesPerSecond: this.pictures / seconds,
			readable: this.ages.length,
			delayMs: { usual: at(this.ages, 0.5), slow: at(this.ages, 0.95) },
			drawingMs: { usual: at(this.took, 0.5), slow: at(this.took, 0.95) },
		};
	}
}

/** Lets the main process measure this session, through the page itself. */
export function offerCheck({ feed }: LiveSession) {
	const showPicture = feed.onDraw;

	const check: LiveCheck = {
		/** How the feed does, with or without reading the time from it, which costs time too. */
		async drawing(ms, readsTime) {
			const measurement = new Measurement();
			const read = createReader();
			feed.onDraw = (canvas, tookMs, isRepeat) => {
				showPicture?.(canvas, tookMs, isRepeat);
				const from = feed.placeOf({ x: 0, y: 0 });
				const to = feed.placeOf({ x: 1, y: 1 });
				const isReadable = readsTime && from && to;
				const box = isReadable && { left: from.x, top: from.y, right: to.x, bottom: to.y };
				measurement.add(box ? read(canvas, box) : null, tookMs);
			};
			await wait(ms);
			feed.onDraw = showPicture;
			return measurement.result();
		},

		/** How the Live window looks to a call that shares it. */
		async outside(source) {
			const track = await captureForLive(source, true);
			const processor = new MediaStreamTrackProcessor({
				track: track as MediaStreamVideoTrack,
				maxBufferSize: 1,
			});
			const frames = processor.readable.getReader();
			const read = createReader();
			let measurement = new Measurement();
			void (async () => {
				for (;;) {
					const { done, value } = await frames.read();
					if (done) return;
					const [from, to] = [feed.placeOf({ x: 0, y: 0 }), feed.placeOf({ x: 1, y: 1 })];
					if (from && to) {
						// Where the picture is in the window, and the window in what is captured.
						const place = feed.canvas.getBoundingClientRect();
						const inWindow = value.displayWidth / window.innerWidth;
						const inPlace = (place.width / feed.canvas.width) * inWindow;
						const [left, top] = [place.left * inWindow, place.top * inWindow];
						const box = {
							left: left + from.x * inPlace,
							top: top + from.y * inPlace,
							right: left + to.x * inPlace,
							bottom: top + to.y * inPlace,
						};
						measurement.add(read(value, box));
					}
					value.close();
				}
			})().catch((error) => console.warn("The check lost the Live window:", error));
			check.watching = async (ms) => {
				measurement = new Measurement();
				await wait(ms);
				return measurement.result();
			};
		},
		async watching() {
			throw new Error("Nothing watches the Live window yet.");
		},
	};
	window.showrunLiveCheck = check;
}
