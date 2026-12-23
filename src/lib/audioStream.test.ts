import { readFile } from "node:fs/promises";
import {
	AudioSample,
	AudioSampleSource,
	BufferSource,
	BufferTarget,
	Output,
	WavOutputFormat,
} from "mediabunny";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openAudioStream } from "./audioStream";

const sampleRate = 8000;

/** One second of stereo audio, with a different level in each channel. */
async function stereoWav() {
	const target = new BufferTarget();
	const file = new Output({ format: new WavOutputFormat(), target });
	const source = new AudioSampleSource({ codec: "pcm-s16" });
	file.addAudioTrack(source);
	await file.start();
	const data = new Float32Array(sampleRate * 2).map((_, i) => (i % 2 ? -0.25 : 0.5));
	await source.add(
		new AudioSample({ data, format: "f32", numberOfChannels: 2, sampleRate, timestamp: 0 }),
	);
	await file.finalize();
	return target.buffer!;
}

describe("audio stream", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("yields the decoded channels in order, with their position", async () => {
		const audio = await openAudioStream(new BufferSource(await stereoWav()));
		expect(audio).toMatchObject({ trackCount: 1, durationSec: 1, sampleRate });

		let frames = 0;
		for await (const { channels, startSec } of audio.blocks()) {
			expect(startSec).toBeCloseTo(frames / sampleRate);
			expect(channels.map(([first]) => first)).toEqual([
				expect.closeTo(0.5, 3),
				expect.closeTo(-0.25, 3),
			]);
			frames += channels[0].length;
		}
		expect(frames).toBe(sampleRate);
		audio.close();
	});

	it("reads the encoded audio up to a time", async () => {
		vi.stubGlobal(
			"EncodedAudioChunk",
			class {
				constructor(chunk: EncodedAudioChunkInit) {
					Object.assign(this, chunk);
				}
			},
		);
		const audio = await openAudioStream(new BufferSource(await stereoWav()));
		expect(audio.decoderConfig).toMatchObject({
			codec: "pcm-s16",
			numberOfChannels: 2,
			sampleRate,
		});
		const readTimes = async (endSec?: number) => {
			const times: number[] = [];
			for await (const chunk of audio.packets(endSec)) times.push(chunk.timestamp);
			return times;
		};
		const times = await readTimes();
		expect(times.length).toBeGreaterThan(2);
		expect(times[0]).toBe(0);
		expect(await readTimes(0.5)).toEqual(times.filter((time) => time < 500_000));
		audio.close();
	});

	it("has no tracks and no length for a silent recording", async () => {
		const video = await readFile("tests/ui/fixtures/filmstrip.mp4");
		const audio = await openAudioStream(new BufferSource(video));
		expect(audio).toMatchObject({ trackCount: 0, durationSec: 0 });
		expect((await audio.blocks().next()).done).toBe(true);
		expect((await audio.packets().getReader().read()).done).toBe(true);
		audio.close();
	});

	it("rejects media it cannot read", async () => {
		await expect(openAudioStream(new BufferSource(new ArrayBuffer(4096)))).rejects.toThrow();
	});
});
