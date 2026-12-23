import { expect, it } from "vitest";
import { AudioProcessorBase } from "./audioProcessorBase";

class TestAudioProcessor extends AudioProcessorBase {
	toPcm = this.audioBufferToPcmParts;
}

it("interleaves channels as little-endian 16-bit PCM and keeps loud samples in range", () => {
	const frames = 70_000;
	const left = new Float32Array(frames);
	const right = new Float32Array(frames);
	left.set([0, 1, -1, 1.5, -1.5]);
	right.set([0.5, -0.5, 0.25, 0, 0]);
	left[frames - 1] = 1;
	right[frames - 1] = -1;
	const buffer = {
		numberOfChannels: 2,
		length: frames,
		getChannelData: (channel: number) => (channel === 0 ? left : right),
	} as unknown as AudioBuffer;

	const parts = new TestAudioProcessor().toPcm(buffer);
	expect(parts.length).toBeGreaterThan(1);
	const pcm = new DataView(
		new Uint8Array(parts.flatMap((part) => [...new Uint8Array(part)])).buffer,
	);
	expect(pcm.byteLength).toBe(frames * 2 * 2);
	const frame = (index: number) => [
		pcm.getInt16(index * 4, true),
		pcm.getInt16(index * 4 + 2, true),
	];
	expect([0, 1, 2, 3, 4, frames - 1].map(frame)).toEqual([
		[0, 16383],
		[32767, -16384],
		[-32768, 8191],
		[32767, 0],
		[-32768, 0],
		[32767, -32768],
	]);
});
