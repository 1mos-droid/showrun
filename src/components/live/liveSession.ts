import { SET_OFF_MS } from "@/components/video-editor/videoPlayback/comingClick";
import { isCapturePermissionDismissed } from "@/hooks/browserScreenCapture";
import type { LiveSetup, LiveStatus } from "@/shared/live";
import { CameraPictures } from "./liveCamera";
import { captureForLive, limitSize } from "./liveCapture";
import { LiveFeed } from "./liveFeed";
import { loadLiveLook } from "./liveLook";
import { LiveTakes } from "./liveTake";
import { PointerSearch } from "./pointerSearch";

/** One recording or live session at a time: they share what follows the pointer. */
async function reserve() {
	const { success, token, message } = await window.electronAPI.reserveRecordingSession();
	if (!success) throw new Error(message);
	return token;
}

/** Everything the Live window does while it is open. */
export class LiveSession {
	private track: MediaStreamTrack | undefined;
	/** The same, once people see it. */
	private shown: { track: MediaStreamTrack; kind: "window" | "screen" } | undefined;
	private readonly takes = new LiveTakes();
	private isRecorded = false;
	private sharesSeen = 0;
	private isEnding = false;
	private isClosed = false;
	private readonly stopPoints: () => void;
	private readonly search: PointerSearch;
	private readonly searches: ReturnType<typeof setInterval> | undefined;
	private readonly camera = new CameraPictures((picture) =>
		window.electronAPI.live.showPicture(picture),
	);

	private constructor(
		readonly feed: LiveFeed,
		readonly setup: LiveSetup,
		private startupToken: string,
	) {
		const { live } = window.electronAPI;
		this.stopPoints = live.onPoints((points) => feed.addPoints(points));
		feed.onBlur = (areas) => this.takes.blur(areas);
		feed.onZoomIn = () => {
			if (this.isRecorded) void live.report({ do: "zoomedIn" });
		};
		this.search = new PointerSearch((area) => feed.read(area));
		if (setup.mayMissPointer) this.searches = setInterval(() => this.searchPointer(), 200);
	}

	static async open(): Promise<LiveSession> {
		const { live, releaseRecordingStartup } = window.electronAPI;
		const setup = await live.setup();
		const token = await reserve();
		try {
			// Clicks are still marked when the pointer is the system's own.
			const look = { ...(await loadLiveLook("window")), showCursor: setup.drawsPointer };
			const feed = await LiveFeed.open(look);
			return new LiveSession(feed, setup, token);
		} catch (error) {
			releaseRecordingStartup(token);
			throw error;
		}
	}

	/** Does what the status asks for. */
	async follow({ phase, shares, isHeld, isSourceGone, options, camera }: LiveStatus) {
		// It is also off before the first word from outside.
		if (phase === "off") return this.sharesSeen > 0 ? this.end() : undefined;
		if (this.camera.follow(camera)) this.feed.drawAgain();
		this.feed.delay(options.isForObs ? SET_OFF_MS : 0);
		this.feed.hold(isHeld);
		if (isSourceGone && shares === this.sharesSeen) this.letGo();
		this.isRecorded = phase === "onAir" && options.savesTake && !this.setup.isCheck;
		this.takes.hold(isHeld);
		this.record();
		if (shares === this.sharesSeen) return;
		this.sharesSeen = shares;
		await this.share();
	}

	/** Told after every drawing, also when it left the picture as it was. */
	drawn(canvas: HTMLCanvasElement, isRepeat: boolean) {
		if (!isRepeat) this.camera.take(canvas);
	}

	/** Without the system's pointer in the picture, Showrun draws one after all. */
	private searchPointer() {
		if (this.shown?.kind !== "window") return;
		const { feed, search } = this;
		const wasMissing = search.isMissing;
		search.look(feed.pointerPlace, Date.now(), feed.delayMs);
		if (search.isMissing !== wasMissing) this.showPointer();
	}

	/** One pointer is enough: the one in the picture, or else Showrun's. */
	private showPointer() {
		this.feed.change({ showCursor: this.drawsPointer });
	}

	private get drawsPointer() {
		const isMissing = this.search.isMissing && this.shown?.kind !== "screen";
		return this.setup.drawsPointer || isMissing;
	}

	close() {
		if (this.isClosed) return;
		this.isClosed = true;
		clearInterval(this.searches);
		this.stopPoints();
		this.feed.onEnd = undefined;
		this.feed.close();
		this.track?.stop();
		window.electronAPI.releaseRecordingStartup(this.startupToken);
	}

	/** A take goes on exactly while people see something. */
	private record() {
		const { shown } = this;
		void this.takes.want((this.isRecorded && shown?.track) || null, shown?.kind);
	}

	/** Live mode is over, and nobody sees this window any more. */
	private async end() {
		if (this.isClosed || this.isEnding) return;
		this.isEnding = true;
		const { takes, drawsPointer } = this;
		await takes.want(null);
		this.close();
		const opensEditor = await takes.open(!drawsPointer).catch((error) => {
			console.error("The take could not be opened:", error);
			takes.problem = String(error?.message ?? error);
			return false;
		});
		await window.electronAPI.live.report({
			do: "ended",
			opensEditor,
			problem: takes.problem,
		});
	}

	/** Its last picture would stay, if only the desktop noticed that it is gone. */
	private letGo() {
		if (!this.track) return;
		this.shown = undefined;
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
			if (this.sharesSeen > 1) await this.beginAgain();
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
			this.shown = { track, kind: isWindow ? "window" : "screen" };
			this.search.clear();
			this.showPointer();
			this.record();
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

	/** The system's picker only tells whoever has reserved the recording what was chosen. */
	private async beginAgain() {
		this.shown = undefined;
		await this.takes.want(null);
		window.electronAPI.releaseRecordingStartup(this.startupToken);
		this.startupToken = await reserve();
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
