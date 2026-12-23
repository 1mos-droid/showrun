import type { Source } from "mediabunny";
import { openAudioStream } from "@/lib/audioStream";
import type { AudioPeaksData } from "../../timeline/core/timelineTypes";
import { normalizeWaveform } from "./normalizeWaveform";
import { NoAudioError } from "./postWaveform";

const PEAKS_PER_SECOND = 500;
const MAX_WAVEFORM_PEAKS = 200_000;

/** Keeps the loudest sample of every equal slice of a recording. */
export class PeakCollector {
	private readonly peaks: Float32Array;

	constructor(
		private readonly durationSec: number,
		sampleRate: number,
		requestedPeaks: number,
	) {
		const wanted = Math.max(requestedPeaks, Math.floor(durationSec * PEAKS_PER_SECOND));
		// A slice without any sample would show as a gap.
		const available = Math.max(1, Math.floor(durationSec * sampleRate));
		this.peaks = new Float32Array(Math.min(wanted, available, MAX_WAVEFORM_PEAKS));
	}

	/** Adds samples of one channel. Blocks may arrive in any size. */
	add(samples: Float32Array, sampleRate: number, startSec = 0) {
		const { peaks } = this;
		const samplesPerPeak = (this.durationSec * sampleRate) / peaks.length;
		const start = Math.round(startSec * sampleRate);
		let position = Math.max(0, -start);
		while (position < samples.length) {
			const index = Math.floor((start + position) / samplesPerPeak);
			if (index >= peaks.length) return;
			const sliceEnd = Math.ceil((index + 1) * samplesPerPeak) - start;
			const end = Math.min(samples.length, Math.max(position + 1, sliceEnd));
			let loudest = peaks[index];
			for (; position < end; position++) {
				const level = Math.abs(samples[position]);
				if (level > loudest) loudest = level;
			}
			peaks[index] = loudest;
		}
	}

	finish(): AudioPeaksData {
		normalizeWaveform(this.peaks);
		return { peaks: this.peaks, durationMs: this.durationSec * 1000 };
	}
}

/** Decodes the audio a few packets at a time, so its memory use does not grow with the recording. */
export async function streamWaveform(
	media: string | Source,
	requestedPeaks: number,
): Promise<AudioPeaksData> {
	const audio = await openAudioStream(media);
	try {
		if (!(audio.durationSec > 0)) throw new NoAudioError("The media has no audio");
		const collector = new PeakCollector(audio.durationSec, audio.sampleRate, requestedPeaks);
		for await (const { channels, sampleRate, startSec } of audio.blocks()) {
			for (const channel of channels) collector.add(channel, sampleRate, startSec);
		}
		return collector.finish();
	} finally {
		audio.close();
	}
}
