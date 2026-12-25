import { SET_OFF_MS } from "@/components/video-editor/videoPlayback/comingClick";
import { isCapturePermissionDismissed } from "@/hooks/browserScreenCapture";
import type { LiveSetup, LiveStatus } from "@/shared/live";
import { CameraPictures } from "./liveCamera";
import { captureForLive, limitSize } from "./liveCapture";
import { LiveFeed } from "./liveFeed";
import { loadLiveLook } from "./liveLook";

/** Everything the Live window does while it is open. */
export class LiveSession {
	private track: MediaStreamTrack | undefined;
	private sharesSeen = 0;
	private isClosed = false;
	private readonly stopPoints: () => void;
	private readonly camera = new CameraPictures((picture) =>
		window.electronAPI.live.showPicture(picture),
	);

	private constructor(
		readonly feed: LiveFeed,
		readonly setup: LiveSetup,
		private readonly startupToken: string,
	) {
		this.stopPoints = window.electronAPI.live.onPoints((points) => feed.addPoints(points));
	}

	static async open(): Promise<LiveSession> {
		const { live, reserveRecordingSession, releaseRecordingStartup } = window.electronAPI;
		const setup = await live.setup();
		// One recording or live session at a time: they share what follows the pointer.
		const { success, token, message } = await reserveRecordingSession();
		if (!success) throw new Error(message);
		try {
			const feed = await LiveFeed.open(await loadLiveLook("window"));
			return new LiveSession(feed, setup, token);
		} catch (error) {
			releaseRecordingStartup(token);
			throw error;
		}
	}

	/** Does what the status asks for. */
	async follow({ shares, isHeld, isSourceGone, options, camera }: LiveStatus) {
		if (this.camera.follow(camera)) this.feed.drawAgain();
		this.feed.delay(options.isForObs ? SET_OFF_MS : 0);
		this.feed.hold(isHeld);
		if (isSourceGone && shares === this.sharesSeen) this.letGo();
		if (shares === this.sharesSeen) return;
		this.sharesSeen = shares;
		await this.share();
	}

	/** Told after every drawing, also when it left the picture as it was. */
	drawn(canvas: HTMLCanvasElement, isRepeat: boolean) {
		if (!isRepeat) this.camera.take(canvas);
	}

	close() {
		if (this.isClosed) return;
		this.isClosed = true;
		this.stopPoints();
		this.feed.onEnd = undefined;
		this.feed.close();
		this.track?.stop();
		window.electronAPI.releaseRecordingStartup(this.startupToken);
	}

	/** Its last picture would stay, if only the desktop noticed that it is gone. */
	private letGo() {
		if (!this.track) return;
		this.feed.onEnd = undefined;
		this.feed.show(null);
		this.track.stop();
		this.track = undefined;
	}

	/** Shows what is chosen now, and the pointer in it. */
	private async share() {
		const { live, getSelectedSource } = window.electronAPI;
		try {
			const source = await getSelectedSource();
			if (!source) throw new Error("Nothing is chosen to share.");
			const track = await captureForLive(source, this.setup.drawsPointer);
			if (this.isClosed) return track.stop();
			this.feed.onEnd = undefined;
			this.track?.stop();
			this.track = track;
			const { displaySurface } = track.getSettings();
			const isWindow = displaySurface
				? displaySurface === "window"
				: source.id.startsWith("window:");
			const { padding, borderRadius } = await loadLiveLook(isWindow ? "window" : "screen");
			this.feed.change({ padding, borderRadius });
			const frame = await this.firstFrame(track);
			await live.followPointer({ isMonitor: displaySurface === "monitor", frame });
			await limitSize(track);
			await live.report({ do: "shown" });
		} catch (error) {
			if (this.isClosed) return;
			const isCancelled = isCapturePermissionDismissed(error);
			if (!isCancelled) console.error("Nothing could be shared:", error);
			await live.report({
				do: "notShown",
				...(isCancelled ? {} : { problem: String((error as Error)?.message ?? error) }),
			});
		}
	}

	private async firstFrame(track: MediaStreamTrack) {
		const { feed } = this;
		const frame = await new Promise<{ width: number; height: number }>((resolve, reject) => {
			feed.onFirstFrame = resolve;
			feed.onEnd = () => reject(new Error("What was chosen is gone."));
			feed.show(track);
		});
		feed.onEnd = () => void window.electronAPI.live.report({ do: "sourceGone" });
		return frame;
	}
}
