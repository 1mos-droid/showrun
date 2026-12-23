import {
	ADTS,
	AudioSampleSink,
	EncodedPacketSink,
	FLAC,
	Input,
	type InputAudioTrack,
	MATROSKA,
	MP3,
	MP4,
	OGG,
	QTFF,
	type Source,
	UrlSource,
	WAVE,
	WEBM,
} from "mediabunny";

export interface AudioBlock {
	/** One array per channel. The next block overwrites them. */
	channels: Float32Array<ArrayBuffer>[];
	sampleRate: number;
	/** Position in the media. Negative for padding that an encoder added before the start. */
	startSec: number;
}

export interface AudioStream {
	/** Without any audio, there are no tracks and the duration is zero. */
	trackCount: number;
	durationSec: number;
	sampleRate: number;
	decoderConfig: AudioDecoderConfig | null;
	blocks(): AsyncGenerator<AudioBlock>;
	/** The encoded audio, up to the given time. */
	packets(endSec?: number): ReadableStream<EncodedAudioChunk>;
	close(): void;
}

function readPackets(track: InputAudioTrack | null, endSec = Infinity) {
	const packets = track && new EncodedPacketSink(track).packets();
	return new ReadableStream<EncodedAudioChunk>({
		async pull(controller) {
			const packet = (await packets?.next())?.value;
			if (packet && packet.timestamp < endSec) {
				controller.enqueue(packet.toEncodedAudioChunk());
				return;
			}
			controller.close();
			await packets?.return();
		},
		async cancel() {
			await packets?.return();
		},
	});
}

async function* decodeBlocks(track: InputAudioTrack | null): AsyncGenerator<AudioBlock> {
	if (!track) return;
	let channels: Float32Array<ArrayBuffer>[] = [];
	for await (const sample of new AudioSampleSink(track).samples()) {
		const { numberOfChannels, numberOfFrames, sampleRate, timestamp } = sample;
		try {
			if (channels.length !== numberOfChannels || channels[0].length !== numberOfFrames)
				channels = Array.from(
					{ length: numberOfChannels },
					() => new Float32Array(numberOfFrames),
				);
			for (let planeIndex = 0; planeIndex < numberOfChannels; planeIndex++)
				sample.copyTo(channels[planeIndex], { planeIndex, format: "f32-planar" });
		} finally {
			sample.close();
		}
		yield { channels, sampleRate, startSec: timestamp };
	}
}

/** Reads the audio of a media file from start to end, without loading the file into memory. */
export async function openAudioStream(media: string | Source): Promise<AudioStream> {
	const source =
		typeof media === "string"
			? new UrlSource(media, {
					// Read-ahead reaches 8 MB. A smaller cache drops it before use, and
					// the recording is then read several times.
					maxCacheSize: 32 * 1024 * 1024,
					parallelism: 1,
					getRetryDelay: () => null,
				})
			: media;
	const input = new Input({
		formats: [MP4, QTFF, WEBM, MATROSKA, WAVE, MP3, ADTS, OGG, FLAC],
		source,
	});
	try {
		const tracks = await input.getAudioTracks();
		const track = await input.getPrimaryAudioTrack();
		return {
			trackCount: tracks.length,
			durationSec: (await track?.computeDuration()) ?? 0,
			sampleRate: (await track?.getSampleRate()) ?? 0,
			decoderConfig: (await track?.getDecoderConfig()) ?? null,
			blocks: () => decodeBlocks(track),
			packets: (endSec) => readPackets(track, endSec),
			close: () => input.dispose(),
		};
	} catch (error) {
		input.dispose();
		throw error;
	}
}
