import type { LiveCamera } from "@/shared/live";

/** Takes the pictures for the camera from what the Live window draws. */
export class CameraPictures {
	private camera: LiveCamera | null = null;
	private readonly picture = new OffscreenCanvas(1, 1).getContext("2d", { alpha: false })!;
	private bytes = new Uint8Array(0);
	private isSending = false;
	private isNew = false;

	constructor(private readonly send: (picture: Uint8Array) => void) {}

	/** Answers whether it needs a picture now, for a camera that has just begun. */
	follow(camera: LiveCamera | null): boolean {
		if (camera?.width === this.camera?.width && camera?.height === this.camera?.height)
			return false;
		this.camera = camera;
		if (!camera) return false;
		const { width, height } = camera;
		Object.assign(this.picture.canvas, { width, height });
		this.picture.imageSmoothingQuality = "high";
		this.bytes = new Uint8Array(width * height * 4);
		return true;
	}

	/** Right after a drawing. Later, the graphics card may have thrown it away. */
	take(canvas: HTMLCanvasElement) {
		if (!this.camera) return;
		const { width, height } = this.camera;
		// Another program may have left the camera in a size of another shape.
		const scale = Math.min(width / canvas.width, height / canvas.height);
		const [wide, high] = [canvas.width * scale, canvas.height * scale];
		this.picture.drawImage(canvas, (width - wide) / 2, (height - high) / 2, wide, high);
		this.isNew = true;
		if (!this.isSending) void this.sendNewest();
	}

	/** Reading a picture back takes a moment. What is drawn meanwhile is only read once. */
	private async sendNewest() {
		this.isSending = true;
		while (this.isNew && this.camera) {
			this.isNew = false;
			const { bytes } = this;
			const frame = new VideoFrame(this.picture.canvas, { timestamp: 0 });
			try {
				await frame.copyTo(bytes, { format: "RGBA" });
				if (bytes === this.bytes) this.send(bytes);
			} catch (error) {
				console.error("A picture didn't reach the camera:", error);
			} finally {
				frame.close();
			}
		}
		this.isSending = false;
	}
}
