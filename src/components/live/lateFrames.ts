/** More than the longest delay needs at thirty pictures a second. */
const MOST = 40;

type Waiting = {
	atMs: number;
	open(): VideoFrame;
	forget(): void;
};

/**
 * Pictures that are shown a moment after they came. The capture has only a few
 * to lend and stops when all of them are kept, so these are copies.
 */
export class LateFrames {
	private waiting: Waiting[] = [];
	private readonly spare: ArrayBuffer[] = [];

	/** Keeps a copy of a picture and gives the picture back. */
	async add(frame: VideoFrame, atMs: number) {
		try {
			this.waiting.push(await this.copy(frame, atMs));
		} finally {
			frame.close();
		}
		if (this.waiting.length > MOST) this.waiting.shift()?.forget();
	}

	/** The newest picture up to this moment. It and all before it are gone from here. */
	take(untilMs: number): VideoFrame | null {
		let picture: VideoFrame | null = null;
		while (this.waiting.length && this.waiting[0].atMs <= untilMs) {
			const next = this.waiting.shift();
			if (this.waiting[0]?.atMs > untilMs || !this.waiting.length)
				picture = next?.open() ?? null;
			next?.forget();
		}
		return picture;
	}

	clear() {
		for (const old of this.waiting.splice(0)) old.forget();
		this.spare.length = 0;
	}

	private async copy(frame: VideoFrame, atMs: number): Promise<Waiting> {
		const { format, timestamp, displayWidth, displayHeight, colorSpace } = frame;
		const { width: codedWidth, height: codedHeight } = frame.visibleRect ?? frame.codedRect!;
		if (!format) {
			// It is somewhere on the graphics card, where only the browser gets at it.
			const bitmap = await createImageBitmap(frame);
			return {
				atMs,
				open: () => new VideoFrame(bitmap, { timestamp }),
				forget: () => bitmap.close(),
			};
		}
		const size = frame.allocationSize();
		const spare = this.spare.pop();
		const data = spare?.byteLength === size ? spare : new ArrayBuffer(size);
		const layout = await frame.copyTo(data);
		return {
			atMs,
			open: () =>
				new VideoFrame(data, {
					format,
					codedWidth,
					codedHeight,
					displayWidth,
					displayHeight,
					timestamp,
					layout,
					colorSpace: colorSpace.toJSON(),
				}),
			forget: () => void this.spare.push(data),
		};
	}
}
