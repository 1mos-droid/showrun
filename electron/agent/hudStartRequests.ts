// An agent can ask for a recording while the recording bar is closed (the
// editor replaces it after every take) or still loading. The request waits
// here until the bar's recorder says it is listening, so a second take needs
// no one to reopen the bar by hand.

/** A request older than this is dropped: the agent has stopped waiting for it. */
export const HUD_START_REQUEST_LIFETIME_MS = 30_000;

type HudContents = {
	id: number;
	isDestroyed(): boolean;
	send(channel: string): void;
	once(event: "destroyed", listener: () => void): unknown;
};

export const START_RECORDING_FROM_AGENT_CHANNEL = "start-recording-from-agent";

export function createHudStartRequests({
	getHudContents,
	openHud,
	now = Date.now,
}: {
	/** The recording bar's web contents, or null when the bar is closed. */
	getHudContents: () => HudContents | null;
	/** Opens or shows the recording bar. */
	openHud: () => void;
	now?: () => number;
}) {
	const listening = new Set<number>();
	let pendingUntil = 0;

	return {
		/** Starts a recording now, or as soon as the bar's recorder listens. */
		request() {
			const hud = getHudContents();
			if (hud && !hud.isDestroyed() && listening.has(hud.id)) {
				pendingUntil = 0;
				hud.send(START_RECORDING_FROM_AGENT_CHANNEL);
				return;
			}
			pendingUntil = now() + HUD_START_REQUEST_LIFETIME_MS;
			openHud();
		},
		/**
		 * The bar's recorder now listens. Returns true when a request was
		 * waiting for it; the recorder starts at once in that case.
		 */
		listenerReady(sender: HudContents): boolean {
			const hud = getHudContents();
			if (!hud || hud.id !== sender.id || sender.isDestroyed()) return false;
			if (!listening.has(sender.id)) {
				listening.add(sender.id);
				sender.once("destroyed", () => listening.delete(sender.id));
			}
			const pending = pendingUntil > now();
			pendingUntil = 0;
			return pending;
		},
		/** Drops a request the agent no longer waits for. */
		cancel() {
			pendingUntil = 0;
		},
	};
}
