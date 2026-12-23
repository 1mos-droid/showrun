import { readFile } from "node:fs/promises";
import {
	AudioSample,
	AudioSampleSource,
	BufferSource,
	BufferTarget,
	Output,
	WavOutputFormat,
} from "mediabunny";
import { describe, expect, it } from "vitest";
import { NoAudioError } from "./postWaveform";
import { PeakCollector, streamWaveform } from "./waveformPeaks";

const sampleRate = 48_000;

/** Silence with a loud 1 ms click at every given second. */
function withClicks(durationSec: number, clicksSec: number[]) {
	const samples = new Float32Array(durationSec * sampleRate);
	for (const click of clicksSec) {
		const start = Math.round(click * sampleRate);
		samples.fill(-0.5, start, start + sampleRate / 1000);
	}
	return samples;
}

async function wav(channels: Float32Array[]) {
	const target = new BufferTarget();
	const file = new Output({ format: new WavOutputFormat(), target });
	const source = new AudioSampleSource({ codec: "pcm-s16" });
	file.addAudioTrack(source);
	await file.start();
	const data = new Float32Array(channels.flatMap((channel) => [...channel]));
	const format = "f32-planar";
	const numberOfChannels = channels.length;
	await source.add(new AudioSample({ data, format, numberOfChannels, sampleRate, timestamp: 0 }));
	await file.finalize();
	return new BufferSource(target.buffer!);
}

function clickTimes({ peaks, durationMs }: { peaks: Float32Array; durationMs: number }) {
	const times: number[] = [];
	peaks.forEach((peak, i) => {
		if (peak > 0.5) times.push((i * durationMs) / peaks.length);
	});
	return times;
}

describe("streamed waveform", () => {
	it("places loud moments of either channel at their time", async () => {
		const channels = [withClicks(10, [1.5]), withClicks(10, [7])];
		const waveform = await streamWaveform(await wav(channels), 100);

		expect(waveform.durationMs).toBe(10_000);
		expect(waveform.peaks).toHaveLength(5000);
		expect(clickTimes(waveform)).toEqual([1500, 7000]);
	});

	it("reports media without audio instead of failing to decode it", async () => {
		const video = await readFile("tests/ui/fixtures/filmstrip.mp4");
		await expect(streamWaveform(new BufferSource(video), 100)).rejects.toThrow(NoAudioError);
	});
});

describe("PeakCollector", () => {
	it("gives the same peaks for any block size", () => {
		const samples = withClicks(3, [0, 0.4567, 1.2345, 2.9989]);
		const whole = new PeakCollector(3, sampleRate, 700);
		whole.add(samples, sampleRate);

		const blocks = new PeakCollector(3, sampleRate, 700);
		for (let start = 0; start < samples.length; start += 1021) {
			blocks.add(samples.subarray(start, start + 1021), sampleRate, start / sampleRate);
		}
		expect(blocks.finish()).toEqual(whole.finish());
	});

	it("leaves out samples before the start and after the end", () => {
		const collector = new PeakCollector(1, sampleRate, 1000);
		const second = withClicks(1, [0.25]);
		collector.add(withClicks(1, [0.1, 0.9]), sampleRate, -0.5);
		collector.add(second, sampleRate, 0.5);
		expect(clickTimes(collector.finish())).toEqual([400, 750]);
	});

	it("fills every slice of a sound shorter than the requested peaks", () => {
		const collector = new PeakCollector(0.01, sampleRate, 2048);
		collector.add(new Float32Array(480).fill(0.3), sampleRate);
		const { peaks } = collector.finish();
		expect(peaks).toHaveLength(480);
		expect(Math.min(...peaks)).toBe(1);
	});

	it("limits the peaks of very long recordings", () => {
		expect(new PeakCollector(36_000, sampleRate, 2048).finish().peaks).toHaveLength(200_000);
	});
});
