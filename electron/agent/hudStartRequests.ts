import type { AgentStartOptions } from "../../src/shared/agentStart";

// An agent can ask for a recording while the recording bar is closed (the
// editor replaces it after every take) or still loading. The request waits
// here until the bar's recorder says it is listening, so a second take needs
// no one to reopen the bar by hand.

/** A request older than this is dropped: the agent has stopped waiting for it. */
export const HUD_START_REQUEST_LIFETIME_MS = 30_000;

type HudContents = {
	id: number;
	isDestroyed(): boolean;
	send(channel: string, options: AgentStartOptions): void;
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
	let pending: { until: number; options: AgentStartOptions } | null = null;

	return {
		/** Starts a recording now, or as soon as the bar's recorder listens. */
		request(options: AgentStartOptions = {}) {
			const hud = getHudContents();
			if (hud && !hud.isDestroyed() && listening.has(hud.id)) {
				pending = null;
				hud.send(START_RECORDING_FROM_AGENT_CHANNEL, options);
				return;
			}
			pending = { until: now() + HUD_START_REQUEST_LIFETIME_MS, options };
			openHud();
		},
		/**
		 * The bar's recorder now listens. Returns the request that was waiting
		 * for it; the recorder starts at once in that case.
		 */
		listenerReady(sender: HudContents): AgentStartOptions | null {
			const hud = getHudContents();
			if (!hud || hud.id !== sender.id || sender.isDestroyed()) return null;
			if (!listening.has(sender.id)) {
				listening.add(sender.id);
				sender.once("destroyed", () => listening.delete(sender.id));
			}
			const options = pending && pending.until > now() ? pending.options : null;
			pending = null;
			return options;
		},
		/** Drops a request the agent no longer waits for. */
		cancel() {
			pending = null;
		},
	};
}
