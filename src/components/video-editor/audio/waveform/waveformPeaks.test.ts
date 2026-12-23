import { readFile } from "node:fs/promises";
import { BufferSource } from "mediabunny";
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

function wav(channels: Float32Array[]) {
	const frames = channels[0].length;
	const dataBytes = frames * channels.length * 2;
	const view = new DataView(new ArrayBuffer(44 + dataBytes));
	const text = (offset: number, value: string) => {
		for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
	};
	text(0, "RIFF");
	view.setUint32(4, 36 + dataBytes, true);
	text(8, "WAVEfmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, channels.length, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * channels.length * 2, true);
	view.setUint16(32, channels.length * 2, true);
	view.setUint16(34, 16, true);
	text(36, "data");
	view.setUint32(40, dataBytes, true);
	for (let i = 0; i < frames; i++) {
		for (let c = 0; c < channels.length; c++) {
			view.setInt16(44 + (i * channels.length + c) * 2, channels[c][i] * 0x7fff, true);
		}
	}
	return view.buffer as ArrayBuffer;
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
		const waveform = await streamWaveform(new BufferSource(wav(channels)), 100);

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
