/** More than the longest delay needs at thirty pictures a second. */
const MOST = 40;

/**
 * Pictures that are shown a moment after they came. The capture has only a few
 * to lend and stops when all of them are kept, so these are copies.
 */
export class LateFrames {
	private waiting: { atMs: number; copy: ImageBitmap }[] = [];

	/** Keeps a copy of a picture and gives the picture back. */
	async add(frame: VideoFrame, atMs: number) {
		try {
			this.waiting.push({ atMs, copy: await createImageBitmap(frame) });
		} finally {
			frame.close();
		}
		if (this.waiting.length > MOST) this.waiting.shift()?.copy.close();
	}

	/** The newest picture up to this moment. It and all before it are gone from here. */
	take(untilMs: number): VideoFrame | null {
		const due = this.waiting.filter(({ atMs }) => atMs <= untilMs);
		this.waiting = this.waiting.slice(due.length);
		const newest = due[due.length - 1];
		const picture = newest
			? new VideoFrame(newest.copy, { timestamp: newest.atMs * 1000 })
			: null;
		for (const { copy } of due) copy.close();
		return picture;
	}

	clear() {
		for (const { copy } of this.waiting.splice(0)) copy.close();
	}
}
