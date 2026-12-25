import {
	computeBitrate,
	DEFAULT_HEIGHT,
	DEFAULT_WIDTH,
	HIGH_FRAME_RATE_BOOST,
} from "@/hooks/recorderCaptureOptions";
import type { RecordingFileWriter } from "@/hooks/recordingFileWriter";
import { getRecordingMimeTypes } from "@/hooks/recordingMimeType";
import { startScreenRecorder } from "@/hooks/screenRecorder";

type SavedFile = Awaited<ReturnType<RecordingFileWriter["finish"]>>;
/** The editor leaves more room around a window than around a screen. */
type SourceKind = "window" | "screen";

/**
 * What is shared, recorded plainly while it is live: the editor adds the look
 * and the camera. It ends by itself when what is shared is gone.
 */
export class LiveTake {
	private heldMs = 0;
	private heldAtMs: number | null = null;
	private readonly lastsMs: Promise<number>;
	/** The recording is over, so that another one can begin. */
	readonly ended: Promise<void>;

	private constructor(
		readonly kind: SourceKind,
		private readonly recorder: MediaRecorder,
		private readonly writer: RecordingFileWriter,
		streamId: string,
		startedAtMs: number,
	) {
		this.lastsMs = new Promise((resolve) => {
			const end = () => resolve((this.heldAtMs ?? Date.now()) - startedAtMs - this.heldMs);
			if (recorder.state === "inactive") end();
			else recorder.addEventListener("stop", end, { once: true });
		});
		this.ended = this.lastsMs
			.then(() => window.electronAPI.setRecordingState(false, undefined, undefined, streamId))
			.catch((error) => console.warn("The take may still count as running:", error));
	}

	static async start(track: MediaStreamTrack, kind: SourceKind): Promise<LiveTake> {
		const { width = DEFAULT_WIDTH, height = DEFAULT_HEIGHT } = track.getSettings();
		const started = await startScreenRecorder(
			new MediaStream([track]),
			track,
			getRecordingMimeTypes(),
			{
				// Live mode has half as many pictures as a recording.
				videoBitsPerSecond: computeBitrate(width, height) / HIGH_FRAME_RATE_BOOST,
				audioBitsPerSecond: undefined,
			},
			true,
			Date.now(),
			() => false,
			(message) => console.error("The take ends early:", message),
		);
		if (!started) throw new Error("The recording was cancelled.");
		const { recorder, writer, streamId, portalStart } = started;
		recorder.ondataavailable = ({ data }) => writer.write(data);
		const startedAtMs = (await portalStart?.startedAt) ?? null;
		if (startedAtMs === null) {
			await writer.discard();
			throw new Error(writer.failureMessage || "There is no picture of what is shared.");
		}
		const take = new LiveTake(kind, recorder, writer, streamId, startedAtMs);
		await window.electronAPI.setRecordingState(true, startedAtMs, false, streamId);
		return take;
	}

	/** What happens meanwhile isn't in it. */
	hold(isHeld: boolean) {
		const { recorder } = this;
		const { pauseCursorCapture, resumeCursorCapture } = window.electronAPI;
		const nowMs = Date.now();
		if (isHeld && recorder.state === "recording") {
			recorder.pause();
			this.heldAtMs = nowMs;
			void pauseCursorCapture(nowMs);
		} else if (!isHeld && recorder.state === "paused") {
			recorder.resume();
			this.heldMs += nowMs - (this.heldAtMs ?? nowMs);
			this.heldAtMs = null;
			void resumeCursorCapture(nowMs);
		}
	}

	stop() {
		if (this.recorder.state !== "inactive") this.recorder.stop();
		return this.ended;
	}

	/** Completes the file. Showrun then takes it for what the editor shows. */
	async save(): Promise<SavedFile> {
		await this.ended;
		return this.writer.finish(await this.lastsMs);
	}
}

/** The takes of one live session: a new one for everything that is shared. */
export class LiveTakes {
	private readonly all: LiveTake[] = [];
	private take: LiveTake | undefined;
	/** What is recorded now, or was until its take ended early. */
	private track: MediaStreamTrack | null = null;
	private isHeld = false;
	private turn: Promise<void> = Promise.resolve();
	/** Why there is no take, or not all of it. */
	problem: string | undefined;

	/** Records this from now on, or nothing. */
	want(track: MediaStreamTrack | null, kind: SourceKind = "screen"): Promise<void> {
		this.turn = this.turn.then(async () => {
			if (track === this.track) return;
			this.track = track;
			await this.take?.stop();
			this.take = undefined;
			if (!track) return;
			try {
				this.take = await LiveTake.start(track, kind);
				this.all.push(this.take);
				this.take.hold(this.isHeld);
			} catch (error) {
				console.error("Live mode isn't recorded:", error);
				this.problem = String((error as Error)?.message ?? error);
			}
		});
		return this.turn;
	}

	hold(isHeld: boolean) {
		this.isHeld = isHeld;
		this.take?.hold(isHeld);
	}

	/**
	 * Opens the last take in the editor. The others wait on Home, with all the
	 * other recordings. False when there is none, and the editor stays closed.
	 */
	async open(isPointerInPicture: boolean): Promise<boolean> {
		await this.want(null);
		if (this.all.length === 0) return false;
		const api = window.electronAPI;
		const isLoading = await api.openLoadingRecordingEditor().then(
			({ success }) => success,
			() => false,
		);
		let best: { path: string; kind: SourceKind } | undefined;
		for (const take of this.all.splice(0)) {
			const { success, path, message } = await take.save();
			if (success && path) best = { path, kind: take.kind };
			else this.problem = message ?? this.problem;
		}
		if (best) {
			await api.setCurrentVideoPath(best.path, {
				hideOverlayCursorByDefault: isPointerInPicture,
				captureSourceKind: best.kind,
			});
			if (!isLoading) await api.switchToEditor();
		}
		if (isLoading) await api.finishRecordingEditor(best ? undefined : this.problem);
		return Boolean(best) || isLoading;
	}
}
