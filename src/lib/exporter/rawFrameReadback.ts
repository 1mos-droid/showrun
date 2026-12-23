/**
 * Reads a rendered frame as RGBA with the bottom row first. That is the order FFmpeg's
 * rawvideo route expects, because its filter chain starts with `vflip`.
 *
 * WebGL keeps its rows bottom-up, so its drawing buffer is read as it is. Any other
 * canvas (WebGPU, or the Canvas2D annotation composite) is drawn upside down first.
 * Neither case flips rows in JavaScript, which would need a second frame-sized buffer.
 *
 * Call it in the same task as the render: WebGL may clear the drawing buffer once the
 * frame has been presented.
 */
export function readCanvasBottomUp(
	source: HTMLCanvasElement,
	getScratchCanvas: () => HTMLCanvasElement,
): Uint8Array {
	const { width, height } = source;
	// A canvas has one context type, so this is null unless Pixi rendered it with WebGL 2.
	const gl = source.getContext("webgl2");
	if (gl) {
		const pixels = new Uint8Array(width * height * 4);
		// Pixi tracks its own bindings, so put back whichever framebuffer it was reading.
		const boundFramebuffer = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
		gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
		gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
		gl.bindFramebuffer(gl.READ_FRAMEBUFFER, boundFramebuffer);
		return pixels;
	}

	const scratch = getScratchCanvas();
	// Assigning a size reallocates the canvas even when the size is unchanged.
	if (scratch.width !== width) scratch.width = width;
	if (scratch.height !== height) scratch.height = height;
	// Opaque, so that a see-through wallpaper ends up on black here as in every other route.
	const context = scratch.getContext("2d", { willReadFrequently: true, alpha: false });
	if (!context) throw new Error("Canvas readback is unavailable for bundled FFmpeg export");
	context.setTransform(1, 0, 0, -1, 0, height);
	// Replace the previous frame instead of blending with it.
	context.globalCompositeOperation = "copy";
	context.imageSmoothingEnabled = false;
	context.drawImage(source, 0, 0);
	const { data } = context.getImageData(0, 0, width, height);
	return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}
