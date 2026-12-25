import { toast } from "@/components/ui/toast";
import { translate } from "@/i18n/runtime";
import { beginAppOperation } from "@/lib/feedback/diagnostics";
import { waitForBrowserCaptureFrame } from "./browserScreenCapture";
import {
	AUDIO_BITRATE_SYSTEM,
	AUDIO_BITRATE_VOICE,
	BITS_PER_MEGABIT,
	CODEC_ALIGNMENT,
	computeBitrate,
	DEFAULT_HEIGHT,
	DEFAULT_WIDTH,
	TARGET_FRAME_RATE,
} from "./recorderCaptureOptions";
import type { RecorderContext } from "./recorderContext";
import { startScreenRecorder } from "./screenRecorder";

export async function startBrowserRecorder(
	context: Pick<
		RecorderContext,
		| "getMimeTypes"
		| "stream"
		| "recordingSessionTimestamp"
		| "screenWriter"
		| "mediaRecorder"
		| "browserFinalizing"
		| "setFinalizing"
		| "openLoadingEditor"
		| "setRecording"
		| "cleanupCapturedMedia"
		| "getRecordingDurationMs"
		| "notifyRecordingFinalizationFailure"
		| "finalizeRecordingSession"
		| "pendingWebcamPathPromise"
		| "resolvedWebcamPath"
		| "webcamTimeOffsetMs"
		| "hideEditorOverlayCursorByDefault"
		| "captureSourceKind"
		| "beginWebcamCapture"
		| "resetRecordingClock"
		| "webcamStartTime"
	>,
	{
		videoTrack,
		systemAudioIncluded,
		startWasCancelled,
		runPortalCountdown,
	}: {
		videoTrack: MediaStreamTrack;
		systemAudioIncluded: boolean;
		startWasCancelled: () => boolean;
		runPortalCountdown?: () => Promise<boolean>;
	},
) {
	const {
		getMimeTypes,
		stream,
		recordingSessionTimestamp,
		screenWriter,
		mediaRecorder,
		browserFinalizing,
		setFinalizing,
		openLoadingEditor,
		setRecording,
		cleanupCapturedMedia,
		getRecordingDurationMs,
		notifyRecordingFinalizationFailure,
		finalizeRecordingSession,
		pendingWebcamPathPromise,
		resolvedWebcamPath,
		webcamTimeOffsetMs,
		hideEditorOverlayCursorByDefault,
		captureSourceKind,
		beginWebcamCapture,
		resetRecordingClock,
		webcamStartTime,
	} = context;
	if (startWasCancelled()) return;
	let frameAvailable = true;
	if (runPortalCountdown) {
		frameAvailable = await waitForBrowserCaptureFrame(videoTrack);
		if (startWasCancelled()) return;
		if (frameAvailable && videoTrack.readyState !== "ended") {
			const continueRecording = await runPortalCountdown();
			if (!continueRecording || startWasCancelled()) return;
		}
	}
	if (!frameAvailable || videoTrack.readyState === "ended")
		throw Error(
			translate(
				"notifications.noFrames",
				"No video frames were captured. Please record again.",
			),
		);

	const settings = videoTrack.getSettings();
	// After the first frame this is the shared surface's real size. Main matches
	// it to a display, since Electron labels every portal stream as a window.
	const portalFrame =
		settings.width && settings.height
			? { width: settings.width, height: settings.height }
			: undefined;
	let {
		width = DEFAULT_WIDTH,
		height = DEFAULT_HEIGHT,
		frameRate = TARGET_FRAME_RATE,
		displaySurface,
	} = settings;

	width = Math.floor(width / CODEC_ALIGNMENT) * CODEC_ALIGNMENT;
	height = Math.floor(height / CODEC_ALIGNMENT) * CODEC_ALIGNMENT;

	const videoBitsPerSecond = computeBitrate(width, height);
	const capturedStream = stream.current!;
	const hasAudio = capturedStream.getAudioTracks().length > 0;
	const audioBitsPerSecond = hasAudio
		? systemAudioIncluded
			? AUDIO_BITRATE_SYSTEM
			: AUDIO_BITRATE_VOICE
		: undefined;
	const started = await startScreenRecorder(
		capturedStream,
		videoTrack,
		getMimeTypes(),
		{
			audioBitsPerSecond,
			videoBitsPerSecond,
		},
		Boolean(runPortalCountdown),
		recordingSessionTimestamp.current ?? Date.now(),
		startWasCancelled,
		(message) => toast.error(message),
	);
	if (!started) return;
	const { recorder, mimeType, requestedAt, portalStart, writer, streamId } = started;

	console.log(
		`Recording at ${width}x${height} @ ${frameRate ?? TARGET_FRAME_RATE}fps using ${mimeType ?? "browser default"} / ${Math.round(
			videoBitsPerSecond / BITS_PER_MEGABIT,
		)} Mbps`,
	);

	screenWriter.current = writer;
	mediaRecorder.current = recorder;
	recorder.ondataavailable = (event) => writer.write(event.data);
	// A monitor resize ends a crop even if its microphone track stays live.
	if (hasAudio)
		videoTrack.addEventListener(
			"ended",
			() => {
				if (recorder.state !== "inactive") recorder.stop();
			},
			{ once: true },
		);
	let recordingStarted = false;
	let stoppedDuringStartup = false;
	let activated = false;
	const finalize = async () => {
		const operation = beginAppOperation("recording.browser-finalize");
		// Also covers MediaRecorder stopping itself after a write/encoder failure.
		browserFinalizing.current = true;
		setFinalizing(true);
		setRecording(false);
		// Also covers a browser recorder that stops itself before its final write.
		if (!writer.isCancelled) openLoadingEditor();
		await window.electronAPI
			.setRecordingState(false, undefined, undefined, activated ? streamId : undefined)
			.catch((error) => console.warn("Could not reset recording state", error));
		cleanupCapturedMedia();
		if (writer.isCancelled) {
			operation.finish("cancelled");
			try {
				await writer.discard();
			} finally {
				browserFinalizing.current = false;
				setFinalizing(false);
			}
			return;
		}
		try {
			operation.step("finish-file");
			const videoResult = await writer.finish(getRecordingDurationMs(Date.now()));
			if (!videoResult.success) {
				operation.finish("failed");
				console.error("Failed to store video:", videoResult.message);
				await notifyRecordingFinalizationFailure(
					videoResult.message ||
						translate(
							"notifications.saveRecordingFailed",
							"Failed to save the recording.",
						),
				);
				return;
			}

			if (videoResult.path) {
				operation.step("editor-handoff");
				const finalVideoPath = videoResult.path;
				// 1. Launch editor immediately (Optimistic UI)
				await finalizeRecordingSession(finalVideoPath, null);
				operation.finish("succeeded");

				// Once the editor has the screen recording, a missing webcam must
				// not turn that successful handoff into a recording failure.
				const supplemental = beginAppOperation("recording.finalize-sidecars");
				try {
					const webcamPath = pendingWebcamPathPromise.current
						? await pendingWebcamPathPromise.current
						: resolvedWebcamPath.current;
					if (webcamPath) {
						const result = await window.electronAPI.setCurrentRecordingSession(
							{
								videoPath: finalVideoPath,
								webcamPath,
								timeOffsetMs: webcamTimeOffsetMs.current,
								hideOverlayCursorByDefault:
									hideEditorOverlayCursorByDefault.current,
								captureSourceKind: captureSourceKind.current,
							},
							{ supplemental: true },
						);
						if (!result.success)
							throw new Error("Could not attach the webcam recording.");
					}
					supplemental.finish("succeeded");
				} catch (error) {
					supplemental.finish("failed");
					console.warn("Could not attach the webcam recording:", error);
					toast.error(translate("notifications.webcamUnavailable", "Webcam unavailable"));
				} finally {
					window.electronAPI.hudOverlayClose?.();
				}
			} else {
				operation.finish("failed");
				await notifyRecordingFinalizationFailure(
					translate("notifications.saveRecordingFailed", "Failed to save the recording."),
				);
			}
		} catch (error) {
			operation.finish("failed");
			console.error("Error saving recording:", error);
			const message = error instanceof Error ? error.message : String(error);
			await notifyRecordingFinalizationFailure(
				translate(
					"notifications.finalizeRecordingError",
					"Failed to finalize the recording. {{error}}",
					{ error: message },
				),
			);
		} finally {
			await pendingWebcamPathPromise.current?.catch((error) =>
				console.warn("Webcam finalization failed", error),
			);
			browserFinalizing.current = false;
			setFinalizing(false);
		}
	};
	recorder.onstop = () => {
		if (!recordingStarted) {
			stoppedDuringStartup = true;
			return;
		}
		return finalize();
	};
	recorder.onerror = () => {
		setRecording(false);
	};
	const startedAt = portalStart ? await portalStart.startedAt : requestedAt;
	if (startWasCancelled() || startedAt === null) {
		writer.cancel();
		recorder.ondataavailable = null;
		recorder.onstop = null;
		recorder.onerror = null;
		if (recorder.state !== "inactive") recorder.stop();
		mediaRecorder.current = null;
		screenWriter.current = null;
		await writer.discard();
		if (startWasCancelled()) return;
		if (writer.failureMessage) throw new Error(writer.failureMessage);
		throw new Error(
			translate(
				"notifications.noFrames",
				"No video frames were captured. Please record again.",
			),
		);
	}

	recordingStarted = true;
	const clockStartedAt = startedAt ?? requestedAt;
	resetRecordingClock(clockStartedAt);
	// Inactive can precede the final dataavailable and stop events. Replay only
	// an already delivered stop, otherwise let onstop drain those last chunks.
	if (stoppedDuringStartup) return finalize();
	if (recorder.state === "inactive") return;
	beginWebcamCapture();
	webcamTimeOffsetMs.current =
		webcamStartTime.current === null ? 0 : webcamStartTime.current - clockStartedAt;
	setRecording(true);
	activated = true;
	try {
		await window.electronAPI?.setRecordingState(
			true,
			clockStartedAt,
			Boolean(portalStart && displaySurface === "monitor"),
			streamId,
			// Only a portal share needs the frame size to identify its monitor.
			...(portalStart && portalFrame ? [portalFrame] : []),
		);
	} catch (stateError) {
		console.warn("Failed to notify main process that recording started:", stateError);
	}
}
