import { WAVEFORM_DEFAULT_PEAK_COUNT } from "../../timeline/core/constants";
import type { AudioPeaksData } from "../../timeline/core/timelineTypes";
import { getAudioResourceCacheScope, getAudioResourceVersionKey } from "../audioResourceVersion";
import { NoAudioError, postWaveform, type WaveformWorkerResponse } from "./postWaveform";
import WorkerConstructor from "./waveform.worker?worker";
import { VersionedWaveformCache } from "./waveformCache";

const MAX_WAVEFORM_CACHE_ENTRIES = 24;

export class WaveformGenerator {
	private audioContext: AudioContext | null = null;
	private worker: Worker;
	private peaksCache = new VersionedWaveformCache<AudioPeaksData>(MAX_WAVEFORM_CACHE_ENTRIES);
	private pending = new Map<string, Promise<AudioPeaksData>>();
	private workerRequestSeq = 0;
	private workerResolvers = new Map<
		number,
		{ resolve: (waveform: AudioPeaksData) => void; reject: (err: Error) => void }
	>();

	constructor() {
		this.worker = new WorkerConstructor();

		this.worker.addEventListener("message", (event: MessageEvent<WaveformWorkerResponse>) => {
			const response = event.data;
			const resolver = this.workerResolvers.get(response.requestId);
			if (!resolver) return;

			this.workerResolvers.delete(response.requestId);
			if ("waveform" in response) {
				resolver.resolve(response.waveform);
			} else {
				resolver.reject(
					response.noAudio ? new NoAudioError(response.error) : new Error(response.error),
				);
			}
		});

		this.worker.addEventListener("error", (error: ErrorEvent) => {
			console.error("[WaveformGenerator] Worker fatal error:", error);
			const fatalError = error.error ?? new Error(error.message || "Worker crashed");

			// Reject all pending requests if the worker itself crashes
			for (const resolver of this.workerResolvers.values()) {
				resolver.reject(fatalError);
			}
			this.workerResolvers.clear();
		});
	}

	private runWorker(post: (requestId: number) => void): Promise<AudioPeaksData> {
		return new Promise((resolve, reject) => {
			const requestId = ++this.workerRequestSeq;
			post(requestId);
			this.workerResolvers.set(requestId, { resolve, reject });
		});
	}

	private async load(url: string, peakCount: number): Promise<AudioPeaksData> {
		try {
			const absoluteUrl = new URL(url, window.location.href).href;
			return await this.runWorker((requestId) =>
				this.worker.postMessage({ requestId, peakCount, url: absoluteUrl }),
			);
		} catch (error) {
			if (error instanceof NoAudioError) throw error;
			return this.decodeWholeFile(url, peakCount);
		}
	}

	/** Holds the file and all of its PCM in memory. Only for media that cannot be streamed. */
	private async decodeWholeFile(url: string, peakCount: number): Promise<AudioPeaksData> {
		const response = await fetch(url);
		if (!response.ok) {
			throw new Error(`Failed to load media: ${response.status}`);
		}

		const arrayBuffer = await response.arrayBuffer();
		this.audioContext ??= new AudioContext();
		const decoded = await this.audioContext.decodeAudioData(arrayBuffer);
		const channels: Float32Array[] = [];
		for (let i = 0; i < decoded.numberOfChannels; i++) {
			// This decode is private to the waveform. Transfer ownership to the
			// worker instead of copying minutes of PCM on the renderer thread.
			channels.push(decoded.getChannelData(i));
		}
		return this.runWorker((requestId) =>
			postWaveform(this.worker, {
				requestId,
				peakCount,
				channels,
				sampleRate: decoded.sampleRate,
			}),
		);
	}

	public async generate(
		url: string,
		peakCount = WAVEFORM_DEFAULT_PEAK_COUNT,
		resourceVersion = 0,
	): Promise<AudioPeaksData> {
		const cacheScope = `${getAudioResourceCacheScope(url)}::${peakCount}`;
		const cacheKey = getAudioResourceVersionKey(cacheScope, resourceVersion);
		this.peaksCache.activate(cacheScope, cacheKey);
		const cached = this.peaksCache.get(cacheKey);
		if (cached) return cached;

		const inflight = this.pending.get(cacheKey);
		if (inflight) return inflight;

		const request = (async () => {
			const result = await this.load(url, peakCount);
			this.peaksCache.setIfCurrent(cacheScope, cacheKey, result);
			this.pending.delete(cacheKey);
			return result;
		})().catch((error) => {
			this.pending.delete(cacheKey);
			this.peaksCache.deactivateIfCurrent(cacheScope, cacheKey);
			throw error;
		});

		this.pending.set(cacheKey, request);
		return request;
	}
}

export const waveformGenerator = new WaveformGenerator();
