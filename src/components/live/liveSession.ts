import type { LiveSetup } from "@/shared/live";
import { captureForLive, limitSize } from "./liveCapture";
import { LiveFeed } from "./liveFeed";
import { loadLiveLook } from "./liveLook";

/** Everything the Live window does while it is open. */
export class LiveSession {
	private stopPoints: (() => void) | undefined;

	private constructor(
		readonly feed: LiveFeed,
		readonly track: MediaStreamTrack,
		readonly setup: LiveSetup,
		private readonly startupToken: string,
	) {}

	/** Opens a session for the source that is chosen. Aborted, it leaves nothing open. */
	static async start(signal: AbortSignal): Promise<LiveSession> {
		const { live, getSelectedSource, reserveRecordingSession, releaseRecordingStartup } =
			window.electronAPI;
		const [setup, source] = await Promise.all([live.setup(), getSelectedSource()]);
		if (!source) throw new Error("Nothing is chosen to share.");
		signal.throwIfAborted();
		// One recording or live session at a time: they share what follows the pointer.
		const { success, token, message } = await reserveRecordingSession();
		if (!success) throw new Error(message);
		let track: MediaStreamTrack | undefined;
		let feed: LiveFeed | undefined;
		try {
			track = await captureForLive(source, setup.drawsPointer);
			signal.throwIfAborted();
			const { displaySurface } = track.getSettings();
			const isWindow = displaySurface
				? displaySurface === "window"
				: source.id.startsWith("window:");
			feed = await LiveFeed.open(await loadLiveLook(isWindow ? "window" : "screen"));
			signal.throwIfAborted();
			const session = new LiveSession(feed, track, setup, token);
			await session.follow(displaySurface === "monitor");
			signal.throwIfAborted();
			return session;
		} catch (error) {
			feed?.close();
			track?.stop();
			releaseRecordingStartup(token);
			throw error;
		}
	}

	close() {
		this.stopPoints?.();
		this.feed.close();
		this.track.stop();
		window.electronAPI.releaseRecordingStartup(this.startupToken);
	}

	/** Shows what is shared, and the pointer in it. */
	private async follow(isMonitor: boolean) {
		const { feed, track } = this;
		const frame = await new Promise<{ width: number; height: number }>((resolve, reject) => {
			feed.onFirstFrame = resolve;
			feed.onEnd = () => reject(new Error("Nothing was shared."));
			feed.show(track);
		});
		feed.onEnd = undefined;
		this.stopPoints = window.electronAPI.live.onPoints((points) => feed.addPoints(points));
		await window.electronAPI.live.followPointer({ isMonitor, frame });
		await limitSize(track);
	}
}
