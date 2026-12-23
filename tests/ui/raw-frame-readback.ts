import { type AnnotationRegion, DEFAULT_ANNOTATION_STYLE } from "@/components/video-editor/types";
import { FrameRenderer } from "@/lib/exporter/modernFrameRenderer";
import { readCanvasBottomUp } from "@/lib/exporter/rawFrameReadback";

const width = 320;
const height = 180;
const blur: AnnotationRegion = {
	id: "blur",
	type: "blur",
	startMs: 0,
	endMs: 1000,
	content: "",
	position: { x: 40, y: 40 },
	size: { width: 20, height: 20 },
	blurIntensity: 20,
	style: DEFAULT_ANNOTATION_STYLE,
	zIndex: 1,
};

/** Different in every corner, so a flipped or shifted frame cannot pass. */
function makeSource() {
	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext("2d")!;
	const gradient = context.createLinearGradient(0, 0, width, height);
	gradient.addColorStop(0, "#e04010");
	gradient.addColorStop(1, "#1030e0");
	context.fillStyle = gradient;
	context.fillRect(0, 0, width, height);
	context.fillStyle = "white";
	context.fillRect(10, 5, 60, 20);
	return canvas;
}

function topDownPixels(canvas: HTMLCanvasElement) {
	const copy = document.createElement("canvas");
	copy.width = width;
	copy.height = height;
	const context = copy.getContext("2d", { willReadFrequently: true })!;
	// Exported video has no transparency, so see-through parts show black.
	context.fillRect(0, 0, width, height);
	context.drawImage(canvas, 0, 0);
	return context.getImageData(0, 0, width, height).data;
}

async function render(
	annotationRegions: AnnotationRegion[],
	{ cpuFrameStaging = false, wallpaper = "#204060" } = {},
) {
	const renderer = new FrameRenderer({
		width,
		height,
		wallpaper,
		zoomRegions: [],
		showShadow: true,
		shadowIntensity: 0.6,
		backgroundBlur: 0,
		borderRadius: 12,
		padding: 10,
		cropRegion: { x: 0, y: 0, width: 1, height: 1 },
		videoWidth: width,
		videoHeight: height,
		annotationRegions,
		cpuFrameStaging,
	});
	await renderer.initialize();
	const frame = new VideoFrame(makeSource(), { timestamp: 0 });
	const scratch = document.createElement("canvas");
	try {
		await renderer.renderFrame(frame, 0);
		const canvas = renderer.getCanvas();
		const raw = readCanvasBottomUp(canvas, () => scratch);
		const picture = topDownPixels(canvas);
		// The read must not disturb the state Pixi keeps for its next frame.
		await renderer.renderFrame(frame, 33_333);
		const next = readCanvasBottomUp(renderer.getCanvas(), () => scratch);
		return { webgl: canvas.getContext("webgl2") !== null, raw, picture, next };
	} finally {
		frame.close();
		renderer.destroy();
	}
}

/** Counts different color bytes. FFmpeg ignores the alpha channel. */
const differingBytes = (left: ArrayLike<number>, right: ArrayLike<number>, tolerance = 0) => {
	let count = left.length === right.length ? 0 : Number.POSITIVE_INFINITY;
	for (let index = 0; index < left.length; index++)
		if (index % 4 < 3 && Math.abs(left[index] - right[index]) > tolerance) count++;
	return count;
};

async function checkRoute(annotationRegions: AnnotationRegion[], wallpaper?: string) {
	const { webgl, raw, picture, next } = await render(annotationRegions, { wallpaper });
	const expected = new Uint8Array(picture.length);
	const stride = width * 4;
	for (let row = 0; row < height; row++)
		expected.set(
			picture.subarray(row * stride, (row + 1) * stride),
			(height - 1 - row) * stride,
		);
	return {
		webgl,
		// Blending a see-through pixel on black can round by one.
		wrongBytes: differingBytes(raw, expected, wallpaper ? 1 : 0),
		uprightBytes: differingBytes(raw, picture),
		nextFrameBytes: differingBytes(raw, next),
		corner: [...raw.subarray(0, 3)],
	};
}

async function checkStaging() {
	const [gpu, cpu] = [await render([]), await render([], { cpuFrameStaging: true })];
	return differingBytes(gpu.raw, cpu.raw);
}

Object.assign(window, {
	checkRoute: (composite: boolean, wallpaper?: string) =>
		checkRoute(composite ? [blur] : [], wallpaper),
	checkStaging,
});
document.body.dataset.ready = "true";
