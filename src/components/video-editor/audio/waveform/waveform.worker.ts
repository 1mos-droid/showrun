import { UrlSource } from "mediabunny";
import {
	NoAudioError,
	type WaveformWorkerRequest,
	type WaveformWorkerResponse,
} from "./postWaveform";
import { PeakCollector, streamWaveform } from "./waveformPeaks";

interface WorkerContext {
	onmessage: (e: MessageEvent<WaveformWorkerRequest>) => void;
	postMessage: (message: WaveformWorkerResponse, transfer?: Transferable[]) => void;
}

const workerScope = self as unknown as WorkerContext;

async function createWaveform(request: WaveformWorkerRequest) {
	if ("url" in request) {
		const source = new UrlSource(request.url, {
			// Read-ahead reaches 8 MB. A smaller cache drops it before use, and the
			// recording is then read several times.
			maxCacheSize: 32 * 1024 * 1024,
			parallelism: 1,
			getRetryDelay: () => null,
		});
		return streamWaveform(source, request.peakCount);
	}

	const { channels, sampleRate, peakCount } = request;
	const durationSec = (channels[0]?.length ?? 0) / sampleRate;
	if (!(durationSec > 0)) throw new NoAudioError("The media has no audio");
	const collector = new PeakCollector(durationSec, sampleRate, peakCount);
	for (const channel of channels) collector.add(channel, sampleRate);
	return collector.finish();
}

workerScope.onmessage = async ({ data }) => {
	const { requestId } = data;
	try {
		const waveform = await createWaveform(data);
		workerScope.postMessage({ requestId, waveform }, [waveform.peaks.buffer]);
	} catch (error) {
		workerScope.postMessage({
			requestId,
			error: error instanceof Error ? error.message : "Unknown worker error",
			noAudio: error instanceof NoAudioError,
		});
	}
};
