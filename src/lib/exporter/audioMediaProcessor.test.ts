import { afterEach, describe, expect, it, vi } from "vitest";
import { type AudioBlock, openAudioStream } from "@/lib/audioStream";
import { AudioMediaProcessor } from "./audioMediaProcessor";
import { DECODE_BACKPRESSURE_LIMIT } from "./audioProcessorShared";
import { type FinalizationProgressWatchdog, withFinalizationTimeout } from "./finalizationTimeout";

const loadWorker = vi.fn(async () => {});
let stalledStream: ReadableStream | undefined;
const packetCount = DECODE_BACKPRESSURE_LIMIT + 2;
const closeFrame = vi.fn();
const destroyDemuxer = vi.fn();

// Media this reader cannot open takes the older routes.
vi.mock("@/lib/audioStream", () => ({
	openAudioStream: vi.fn(async () => {
		throw new Error("Unsupported format");
	}),
}));

vi.mock("web-demuxer", () => ({
	WebDemuxer: class {
		load = loadWorker;

		async getDecoderConfig() {
			return { codec: "opus", numberOfChannels: 1, sampleRate: 48_000 };
		}

		read() {
			if (stalledStream) return stalledStream;
			return new ReadableStream({
				start(controller) {
					for (let index = 0; index < packetCount; index++) {
						controller.enqueue({ timestamp: index * 20_000 });
					}
					controller.close();
				},
			});
		}

		destroy() {
			destroyDemuxer();
		}
	},
}));

class TestAudioMediaProcessor extends AudioMediaProcessor {
	streamDecode = this.streamDecodeFromUrl;
	decodeSource = this.decodeAudioFromUrl;
	openPackets = this.openAudioPackets;
	bulkDecodeFromUrl = vi.fn(async (): Promise<AudioBuffer | null> => null);
}

class BufferedAudioDecoder {
	state: CodecState = "unconfigured";
	decodeQueueSize = 0;
	ondequeue: (() => void) | null = null;
	private receivedPackets = 0;

	constructor(private readonly callbacks: AudioDecoderInit) {}

	configure() {
		this.state = "configured";
	}

	decode() {
		this.receivedPackets++;
		this.decodeQueueSize++;
		if (this.decodeQueueSize === DECODE_BACKPRESSURE_LIMIT + 1) {
			setTimeout(() => {
				this.decodeQueueSize = 0;
				this.ondequeue?.();
			}, 0);
		}
	}

	async flush() {
		this.callbacks.output({
			numberOfFrames: this.receivedPackets,
			numberOfChannels: 1,
			format: "f32-planar",
			allocationSize: () => this.receivedPackets * Float32Array.BYTES_PER_ELEMENT,
			copyTo: (bytes: ArrayBuffer) => new Float32Array(bytes).fill(0.25),
			close: closeFrame,
		} as unknown as AudioData);
	}

	close() {
		this.state = "closed";
	}
}

afterEach(() => {
	stalledStream = undefined;
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it("falls back to bulk audio decoding if the demuxer worker never starts", async () => {
	vi.useFakeTimers();
	vi.stubGlobal("window", { location: { href: "https://recordly.example/editor" } });
	loadWorker.mockImplementationOnce(() => new Promise<void>(() => {}));
	const processor = new TestAudioMediaProcessor();
	const recovered = { length: 48000 } as AudioBuffer;
	processor.bulkDecodeFromUrl.mockResolvedValue(recovered);
	destroyDemuxer.mockClear();
	const result = processor.decodeSource("https://recordly.example/source.opus");
	await vi.advanceTimersByTimeAsync(31_000);
	expect(destroyDemuxer).toHaveBeenCalledOnce();
	expect(await result).toBe(recovered);
});

it("recovers when a stalled packet reader never acknowledges cancellation", async () => {
	vi.useFakeTimers();
	vi.stubGlobal("window", { location: { href: "https://recordly.example/editor" } });
	vi.stubGlobal("AudioDecoder", BufferedAudioDecoder);
	const cancel = vi.fn(() => new Promise<void>(() => {}));
	stalledStream = new ReadableStream({ cancel });
	const processor = new TestAudioMediaProcessor();
	const recovered = { length: 48000 } as AudioBuffer;
	processor.bulkDecodeFromUrl.mockResolvedValue(recovered);
	destroyDemuxer.mockClear();
	const result = processor.decodeSource("https://recordly.example/source.opus");
	await vi.advanceTimersByTimeAsync(61_000);
	expect(cancel).toHaveBeenCalledOnce();
	expect(destroyDemuxer).toHaveBeenCalledOnce();
	expect(await result).toBe(recovered);
	expect(vi.getTimerCount()).toBe(0);
});

it("keeps the five-minute idle watchdog alive while a long source produces decoded frames", async () => {
	vi.useFakeTimers();
	vi.stubGlobal("window", { location: { href: "https://recordly.example/editor" } });
	vi.stubGlobal(
		"AudioBuffer",
		class {
			getChannelData() {
				return new Float32Array(packetCount * 3);
			}
		},
	);
	vi.stubGlobal(
		"AudioDecoder",
		class extends BufferedAudioDecoder {
			override async flush() {
				for (let i = 0; i < 3; i++) {
					await new Promise((resolve) => setTimeout(resolve, 120_000));
					await super.flush();
				}
			}
		},
	);
	let watchdog: FinalizationProgressWatchdog | null = null;
	const processor = new TestAudioMediaProcessor(() => watchdog?.refreshProgress());
	const result = withFinalizationTimeout({
		promise: processor.streamDecode("https://recordly.example/source.opus"),
		stage: "edited audio rendering",
		effectiveDurationSec: 1380,
		workload: "audio",
		progressAware: true,
		onWatchdogChanged: (value) => {
			watchdog = value;
		},
	});
	const check = expect(result).resolves.toBeTruthy();
	await vi.advanceTimersByTimeAsync(361_000);
	await check;
});

it("drains the source audio decoder when input capacity changes before output", async () => {
	closeFrame.mockClear();
	destroyDemuxer.mockClear();
	vi.stubGlobal("window", { location: { href: "https://recordly.example/editor" } });
	vi.stubGlobal("AudioDecoder", BufferedAudioDecoder);
	vi.stubGlobal(
		"AudioBuffer",
		class {
			private readonly samples: Float32Array;

			constructor({ length }: AudioBufferOptions) {
				this.samples = new Float32Array(length);
			}

			getChannelData() {
				return this.samples;
			}
		},
	);

	const result = await new TestAudioMediaProcessor().streamDecode(
		"https://recordly.example/source.opus",
	);

	expect(result?.getChannelData(0)).toEqual(new Float32Array(packetCount).fill(0.25));
	expect(closeFrame).toHaveBeenCalledOnce();
	expect(destroyDemuxer).toHaveBeenCalledOnce();
}, 1500);

describe("reading a single audio track", () => {
	const closeStream = vi.fn();
	const decoded = (processor: TestAudioMediaProcessor) =>
		processor.decodeSource("https://recordly.example/take.mp4");

	class FakeAudioBuffer {
		readonly numberOfChannels: number;
		readonly channels: Float32Array[];

		constructor({ length, numberOfChannels = 1 }: AudioBufferOptions) {
			this.numberOfChannels = numberOfChannels;
			this.channels = Array.from(
				{ length: numberOfChannels },
				() => new Float32Array(length),
			);
		}

		copyToChannel(samples: Float32Array, channel: number, start: number) {
			const target = this.channels[channel];
			target.set(samples.subarray(0, Math.max(0, target.length - start)), start);
		}
	}

	function setup(
		blocks: () => AsyncGenerator<AudioBlock>,
		{
			trackCount = 1,
			durationSec = 1,
			decoderConfig = { codec: "mp4a.40.2" } as AudioDecoderConfig | null,
			packets = vi.fn(),
		} = {},
	) {
		closeStream.mockClear();
		destroyDemuxer.mockClear();
		vi.stubGlobal("window", { location: { href: "https://recordly.example/editor" } });
		vi.stubGlobal("AudioBuffer", FakeAudioBuffer);
		vi.mocked(openAudioStream).mockResolvedValueOnce({
			trackCount,
			durationSec,
			sampleRate: 10,
			decoderConfig,
			blocks,
			packets,
			close: closeStream,
		});
	}

	const block = (startSec: number, ...channels: number[][]) => ({
		startSec,
		sampleRate: 10,
		channels: channels.map((channel) => new Float32Array(channel)),
	});

	it("puts every block at its time in the media", async () => {
		setup(async function* () {
			// Encoder padding, a pause in the recording, and more than the media lasts.
			yield block(-0.2, [9, 9, 1, 2], [9, 9, 3, 4], [5, 5, 5, 5]);
			yield block(0.8, [6, 7, 9], [8, 9, 9], [5, 5, 5]);
		});
		const activity = vi.fn();
		const processor = new TestAudioMediaProcessor(activity);

		const { channels } = (await decoded(processor)) as unknown as FakeAudioBuffer;
		expect(channels.map((channel) => [...channel])).toEqual([
			[1, 2, 0, 0, 0, 0, 0, 0, 6, 7],
			[3, 4, 0, 0, 0, 0, 0, 0, 8, 9],
		]);
		expect(activity).toHaveBeenCalledOnce();
		expect(closeStream).toHaveBeenCalledOnce();
		expect(destroyDemuxer).not.toHaveBeenCalled();
	});

	it("does not load media without audio in another way", async () => {
		setup(async function* () {}, { trackCount: 0, durationSec: 0 });
		const processor = new TestAudioMediaProcessor();

		expect(await decoded(processor)).toBeNull();
		expect(processor.bulkDecodeFromUrl).not.toHaveBeenCalled();
		expect(destroyDemuxer).not.toHaveBeenCalled();
	});

	it("leaves the choice between several tracks to the fallback", async () => {
		const blocks = vi.fn();
		setup(blocks, { trackCount: 2 });
		vi.stubGlobal("AudioDecoder", undefined);

		await decoded(new TestAudioMediaProcessor());
		expect(blocks).not.toHaveBeenCalled();
		expect(destroyDemuxer).toHaveBeenCalledOnce();
	});

	it("stops when the export is cancelled", async () => {
		const processor = new TestAudioMediaProcessor();
		setup(async function* () {
			yield block(0, [1]);
			processor.cancel();
			yield block(0.1, [1]);
			throw new Error("Read past the cancellation");
		});

		expect(await decoded(processor)).toBeNull();
		expect(processor.bulkDecodeFromUrl).not.toHaveBeenCalled();
		expect(closeStream).toHaveBeenCalledOnce();
	});

	it("tries another reader when decoding stops making progress", async () => {
		vi.useFakeTimers();
		vi.stubGlobal("AudioDecoder", undefined);
		setup(async function* () {
			yield block(0, [1]);
			await new Promise((resolve) => setTimeout(resolve, 25_000));
			yield block(0.1, [1]);
			await new Promise(() => {});
		});
		const processor = new TestAudioMediaProcessor();
		const recovered = { length: 48000 } as AudioBuffer;
		processor.bulkDecodeFromUrl.mockResolvedValue(recovered);

		const result = decoded(processor);
		await vi.advanceTimersByTimeAsync(50_000);
		expect(closeStream).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(15_000);
		expect(closeStream).toHaveBeenCalledOnce();
		expect(await result).toBe(recovered);
		expect(vi.getTimerCount()).toBe(0);
	});

	describe("copying encoded audio", () => {
		const open = () =>
			new TestAudioMediaProcessor().openPackets("https://recordly.example/take.mp4");

		it("reads the only track until it is closed", async () => {
			const packets = vi.fn();
			setup(vi.fn(), { packets });

			const audio = await open();
			expect(await audio?.getDecoderConfig("audio")).toEqual({ codec: "mp4a.40.2" });
			audio?.read("audio", 0, 12);
			expect(packets).toHaveBeenCalledExactlyOnceWith(12);
			expect(closeStream).not.toHaveBeenCalled();
			audio?.close();
			expect(closeStream).toHaveBeenCalledOnce();
		});

		it.each([
			["without audio", { trackCount: 0, decoderConfig: null }],
			["with several tracks", { trackCount: 2 }],
			["with an unknown codec", { decoderConfig: null }],
		])("leaves media %s to the video demuxer", async (_name, media) => {
			setup(vi.fn(), media);
			expect(await open()).toBeNull();
			expect(closeStream).toHaveBeenCalledOnce();
		});

		it("leaves media it cannot open to the video demuxer", async () => {
			expect(await open()).toBeNull();
		});
	});
});
