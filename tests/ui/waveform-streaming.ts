import {
	AudioBufferSource,
	BufferTarget,
	Mp4OutputFormat,
	Output,
	WavOutputFormat,
	WebMOutputFormat,
} from "mediabunny";
import { waveformGenerator } from "@/components/video-editor/audio/waveform/WaveformGenerator";

const formats = {
	webm: { output: () => new WebMOutputFormat(), codec: "opus" },
	mp4: { output: () => new Mp4OutputFormat({ fastStart: false }), codec: "opus" },
	wav: { output: () => new WavOutputFormat(), codec: "pcm-s16" },
} as const;

/** Encodes four seconds with a loud part from second 1 to 2, and returns when it is loud. */
async function loudRangeMs(format: keyof typeof formats) {
	const buffer = new AudioBuffer({ numberOfChannels: 2, length: 4 * 48_000, sampleRate: 48_000 });
	const right = buffer.getChannelData(1);
	for (let i = 48_000; i < 96_000; i++) right[i] = 0.5 * Math.sin(i / 10);

	const { output, codec } = formats[format];
	const target = new BufferTarget();
	const file = new Output({ format: output(), target });
	const source = new AudioBufferSource({ codec, bitrate: 128_000 });
	file.addAudioTrack(source);
	await file.start();
	await source.add(buffer);
	await file.finalize();

	const url = URL.createObjectURL(new Blob([target.buffer!]));
	const { peaks, durationMs } = await waveformGenerator.generate(url);
	URL.revokeObjectURL(url);
	const loud = Array.from(peaks.keys()).filter((i) => peaks[i] > 0.5);
	const toMs = (index: number) => (index * durationMs) / peaks.length;
	return { durationMs, start: toMs(loud[0]), end: toMs(loud[loud.length - 1]) };
}

Object.assign(window, { loudRangeMs });
document.body.dataset.ready = "true";
