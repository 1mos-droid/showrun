import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WaveformWorkerRequest, WaveformWorkerResponse } from "./postWaveform";

type Respond = (request: WaveformWorkerRequest) => Omit<WaveformWorkerResponse, "requestId">;

const worker = vi.hoisted(() => ({ requests: [] as unknown[], respond: null as unknown }));

vi.mock("./waveform.worker?worker", () => ({
	default: class extends EventTarget {
		postMessage(request: WaveformWorkerRequest) {
			worker.requests.push(request);
			const response = (worker.respond as Respond)(request);
			queueMicrotask(() =>
				this.dispatchEvent(
					new MessageEvent("message", {
						data: { requestId: request.requestId, ...response },
					}),
				),
			);
		}
	},
}));

const waveform = { peaks: new Float32Array([0.5, 1]), durationMs: 2000 };
const channel = new Float32Array([0.1, 0.2]);
const fetchFile = vi.fn();

async function generator(respond: Respond) {
	worker.respond = respond;
	const { WaveformGenerator } = await import("./WaveformGenerator");
	return new WaveformGenerator();
}

beforeEach(() => {
	worker.requests = [];
	fetchFile.mockReset().mockResolvedValue({ ok: true, arrayBuffer: async () => null });
	vi.stubGlobal("window", { location: { href: "http://127.0.0.1:4000/editor" } });
	vi.stubGlobal("fetch", fetchFile);
	vi.stubGlobal(
		"AudioContext",
		class {
			decodeAudioData = async () => ({
				numberOfChannels: 1,
				sampleRate: 44_100,
				getChannelData: () => channel,
			});
		},
	);
});
afterEach(() => vi.unstubAllGlobals());

describe("WaveformGenerator", () => {
	it("lets the worker stream the media and never loads the whole file", async () => {
		const waveforms = await generator(() => ({ waveform }));

		expect(await waveforms.generate("/media/take.mp4", 300)).toBe(waveform);
		expect(await waveforms.generate("/media/take.mp4", 300)).toBe(waveform);
		expect(worker.requests).toEqual([
			{ requestId: 1, peakCount: 300, url: "http://127.0.0.1:4000/media/take.mp4" },
		]);
		expect(fetchFile).not.toHaveBeenCalled();
	});

	it("decodes the whole file when it cannot be streamed", async () => {
		const waveforms = await generator((request) =>
			"url" in request ? { error: "Unknown format", noAudio: false } : { waveform },
		);

		expect(await waveforms.generate("http://127.0.0.1/a.amr", 300)).toBe(waveform);
		expect(worker.requests[1]).toMatchObject({
			peakCount: 300,
			channels: [channel],
			sampleRate: 44_100,
		});
	});

	it("does not load a recording that is known to have no audio", async () => {
		const waveforms = await generator(() => ({ error: "No audio", noAudio: true }));

		await expect(waveforms.generate("/media/silent.mp4")).rejects.toThrow("No audio");
		expect(fetchFile).not.toHaveBeenCalled();
	});
});
