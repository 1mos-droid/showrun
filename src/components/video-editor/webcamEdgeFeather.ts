import type { WebcamOverlaySettings } from "./types";
import { scaleWebcamOverlayPixels } from "./webcamOverlay";
import { traceWebcamShapeOnCanvas } from "./webcamShapePath";

/** Keep the edge transition the same size relative to the scene in preview and export. */
export function getWebcamEdgeFeatherPixels(
	frame: WebcamOverlaySettings["previewFrame"],
	viewportWidth: number,
): number {
	return frame === "standard" ? 0 : scaleWebcamOverlayPixels(16, viewportWidth);
}

type Contour = Parameters<typeof traceWebcamShapeOnCanvas>[1];

/** A blurred silhouette of the camera, redrawn only when the camera moves or resizes. */
class FeatherMask {
	readonly canvas = document.createElement("canvas");
	private drawn = "";

	draw(width: number, height: number, contour: Contour, distance: number, blur: string) {
		const { x, y, shape } = contour;
		const key = [width, height, x, y, contour.width, contour.height, contour.radius];
		const wanted = [...key, shape, distance, blur].join();
		if (this.drawn === wanted) return true;
		const context = this.canvas.getContext("2d");
		if (!context) return false;
		if (this.canvas.width !== width) this.canvas.width = width;
		if (this.canvas.height !== height) this.canvas.height = height;
		context.clearRect(0, 0, width, height);
		context.save();
		context.filter = blur;
		context.fillStyle = "white";
		context.beginPath();
		traceWebcamShapeOnCanvas(context, {
			...contour,
			x: x + distance,
			y: y + distance,
			width: contour.width - distance * 2,
			height: contour.height - distance * 2,
			radius: Math.max(0, contour.radius - distance),
		});
		context.fill();
		context.restore();
		this.drawn = wanted;
		return true;
	}
}

/** Blends a blurred perimeter into a sharp center, then feathers its alpha. */
export class WebcamEdgeFeather {
	private source: HTMLCanvasElement | null = null;
	private perimeter: HTMLCanvasElement | null = null;
	private center: FeatherMask | null = null;
	private edge: FeatherMask | null = null;
	/** Where the camera was when the perimeter and masks were last blurred. */
	private blurredPose: Contour | null = null;

	destroy() {
		for (const canvas of [
			this.source,
			this.perimeter,
			this.center?.canvas,
			this.edge?.canvas,
		]) {
			if (canvas) {
				canvas.width = 0;
				canvas.height = 0;
			}
		}
		this.source = null;
		this.perimeter = null;
		this.center = null;
		this.edge = null;
		this.blurredPose = null;
	}

	/**
	 * Feathers the camera drawn on `canvas`. The poses of one motion-blurred frame differ
	 * by a few percent, so after the first they can reuse its blurs, scaled to fit. The
	 * sharp center always comes from `canvas`.
	 */
	apply(canvas: HTMLCanvasElement, contour: Contour, featherPixels: number, reuseBlurs = false) {
		const inset = Math.min(featherPixels, contour.width / 8, contour.height / 8);
		if (!Number.isFinite(inset) || inset <= 0) return;
		const { width, height } = canvas;
		this.source ??= document.createElement("canvas");
		this.perimeter ??= document.createElement("canvas");
		this.center ??= new FeatherMask();
		this.edge ??= new FeatherMask();
		for (const scratch of [this.source, this.perimeter]) {
			if (scratch.width !== width) scratch.width = width;
			if (scratch.height !== height) scratch.height = height;
		}
		const output = canvas.getContext("2d");
		const source = this.source.getContext("2d");
		const perimeter = this.perimeter.getContext("2d");
		if (!output || !source || !perimeter) return;

		if (!reuseBlurs || !this.blurredPose) {
			const blur = `blur(${(inset * 3) / 8}px)`;
			if (
				!this.center.draw(width, height, contour, inset * 2, blur) ||
				!this.edge.draw(width, height, contour, inset, blur)
			)
				return;
			perimeter.clearRect(0, 0, width, height);
			perimeter.save();
			perimeter.filter = blur;
			perimeter.drawImage(canvas, 0, 0);
			perimeter.restore();
			this.blurredPose = contour;
		}
		const from = this.blurredPose;
		const drawBlurred = (context: CanvasRenderingContext2D, image: HTMLCanvasElement) => {
			context.save();
			context.translate(contour.x, contour.y);
			context.scale(contour.width / from.width, contour.height / from.height);
			context.translate(-from.x, -from.y);
			context.drawImage(image, 0, 0);
			context.restore();
		};

		// Retain the original pixels in the center instead of blurring the whole camera.
		source.clearRect(0, 0, width, height);
		source.drawImage(canvas, 0, 0);
		source.save();
		source.globalCompositeOperation = "destination-in";
		drawBlurred(source, this.center.canvas);
		source.restore();

		output.clearRect(0, 0, width, height);
		drawBlurred(output, this.perimeter);
		output.drawImage(this.source, 0, 0);
		output.save();
		output.globalCompositeOperation = "destination-in";
		drawBlurred(output, this.edge.canvas);
		output.restore();
	}
}
