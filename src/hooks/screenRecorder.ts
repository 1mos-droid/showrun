import { translate } from "@/i18n/runtime";
import {
	createBrowserRecordingOptions,
	RECORDER_TIMESLICE_MS,
	RECORDING_FILE_PREFIX,
} from "./recorderCaptureOptions";
import { RecordingFileWriter } from "./recordingFileWriter";
import { getVideoExtensionForMimeType } from "./recordingMimeType";

const PORTAL_RECORDER_START_TIMEOUT_MS = 2000;

function observeRecorderStart(recorder: MediaRecorder, requestedAt: number) {
	const events = new AbortController();
	const cancel = () => events.abort();
	const startedAt = new Promise<number | null>((resolve) => {
		const timeout = setTimeout(() => {
			// Keep the existing clock if Chromium is recording but its event is delayed.
			if (recorder.state === "recording") resolve(requestedAt);
			cancel();
		}, PORTAL_RECORDER_START_TIMEOUT_MS);
		events.signal.addEventListener(
			"abort",
			() => {
				clearTimeout(timeout);
				resolve(null);
			},
			{ once: true },
		);
		const options = { once: true, signal: events.signal };
		recorder.addEventListener(
			"start",
			() => {
				resolve(Date.now());
				cancel();
			},
			options,
		);
		recorder.addEventListener("error", cancel, options);
		recorder.addEventListener("stop", cancel, options);
	});
	return { startedAt, cancel };
}

/** Records a stream into a file of its own, with the first codec that works. */
export async function startScreenRecorder(
	stream: MediaStream,
	videoTrack: MediaStreamTrack,
	mimeTypes: string[],
	bitrates: { videoBitsPerSecond: number; audioBitsPerSecond: number | undefined },
	waitForStart: boolean,
	timestamp: number,
	startWasCancelled: () => boolean,
	/** The file can't be written any more. What it has so far stays. */
	onWriteFailure: (message: string) => void,
) {
	const startWithType = async (mimeType?: string) => {
		const recorder = new MediaRecorder(
			stream,
			createBrowserRecordingOptions({ ...bitrates, mimeType }),
		);
		// Bind storage before video starts so slow file creation cannot drop the
		// first clicks. Each codec attempt owns and cleans up its own output.
		const recordingBlobType = recorder.mimeType || mimeType || "video/webm";

		const writer = new RecordingFileWriter(
			window.electronAPI,
			`${RECORDING_FILE_PREFIX}${timestamp}${getVideoExtensionForMimeType(recordingBlobType)}`,
			recordingBlobType,
			(message) => {
				onWriteFailure(message);
				if (recorder.state !== "inactive") recorder.stop();
			},
		);

		const streamId = await writer.prepare();
		if (
			!streamId ||
			startWasCancelled() ||
			videoTrack.readyState === "ended" ||
			stream.active === false
		) {
			await writer.discard();
			if (startWasCancelled()) return null;
			throw Error(
				writer.failureMessage ||
					translate(
						"notifications.noFrames",
						"No video frames were captured. Please record again.",
					),
			);
		}
		const requestedAt = Date.now();
		const portalStart = waitForStart ? observeRecorderStart(recorder, requestedAt) : undefined;
		try {
			recorder.start(RECORDER_TIMESLICE_MS);
		} catch (error) {
			portalStart?.cancel();
			await writer.discard();
			throw error;
		}
		return { recorder, mimeType, requestedAt, portalStart, writer, streamId };
	};

	for (const mimeType of mimeTypes.slice(0, -1)) {
		try {
			return await startWithType(mimeType);
		} catch (error) {
			if (
				stream.active === false ||
				videoTrack.readyState === "ended" ||
				!(error instanceof DOMException) ||
				(error.name !== "NotSupportedError" && error.name !== "InvalidStateError")
			) {
				throw error;
			}
			console.warn(
				`Could not start the screen recorder with ${mimeType}, trying another codec:`,
				error,
			);
		}
	}

	return startWithType(mimeTypes[mimeTypes.length - 1]);
}
