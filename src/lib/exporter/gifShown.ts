/** Differences up to this are noise of the video, and nobody sees them in 256 colors. */
const TOLERANCE = 4;

const isClose = (a: Uint8ClampedArray, b: Uint8ClampedArray, at: number) =>
	Math.abs(a[at] - b[at]) <= TOLERANCE &&
	Math.abs(a[at + 1] - b[at + 1]) <= TOLERANCE &&
	Math.abs(a[at + 2] - b[at + 2]) <= TOLERANCE;

/**
 * Takes the alpha from every pixel of a frame that is on the screen already. `shown`
 * has the pixels as they were last drawn and learns the new ones, so that a slow
 * change is drawn as soon as it adds up to something.
 */
export function leaveOutShown(data: Uint8ClampedArray, shown: Uint8ClampedArray): void {
	const now = new Uint32Array(data.buffer, data.byteOffset, data.length / 4);
	const before = new Uint32Array(shown.buffer, shown.byteOffset, shown.length / 4);
	for (let pixel = 0, at = 0; pixel < now.length; pixel++, at += 4) {
		if (now[pixel] === before[pixel] || isClose(data, shown, at)) data[at + 3] = 0;
		else before[pixel] = now[pixel];
	}
}
