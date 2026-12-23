import type { AudioPeaksData } from "../../timeline/core/timelineTypes";

/** Audio that has already been decoded completely. */
export interface DecodedWaveformRequest {
	requestId: number;
	peakCount: number;
	channels: Float32Array[];
	sampleRate: number;
}

export type WaveformWorkerRequest =
	| { requestId: number; peakCount: number; url: string }
	| DecodedWaveformRequest;

export type WaveformWorkerResponse =
	| { requestId: number; waveform: AudioPeaksData }
	| { requestId: number; error: string; noAudio: boolean };

/** The media was read and holds no audio, so decoding it another way cannot help. */
export class NoAudioError extends Error {}

/** The decoded channel buffers are exclusively owned by this request. */
export function postWaveform(worker: Pick<Worker, "postMessage">, request: DecodedWaveformRequest) {
	const buffers = [...new Set(request.channels.map((channel) => channel.buffer))];
	try {
		worker.postMessage(request, buffers);
	} catch (error) {
		// If a Web Audio implementation does not allow detaching its channel
		// buffers, fall back to structured cloning rather than losing the peaks.
		if (!(error instanceof DOMException) || error.name !== "DataCloneError") throw error;
		worker.postMessage(request);
	}
}
