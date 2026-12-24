import type { ChildProcess } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { answerThrough, type HiddenAnswers } from "./link";
import { onScreen, type ScreenSize, startVirtualScreen, type VirtualScreen } from "./virtualScreen";

// The person's side of the hidden screen. A second Showrun runs there, and
// while it does, the agents' tools go to that one.

export type HiddenScreen = {
	/** Opens it, or says what an app needs to open there when it is open already. */
	open(size?: ScreenSize): Promise<{ env: Record<string, string>; size: ScreenSize }>;
	/** False when there was none. */
	close(): Promise<boolean>;
	/**
	 * "lost" when it ended without anyone closing it. Its tools stay away from
	 * the person's own screen then, until the agent says that it knows.
	 */
	state(): "closed" | "opening" | "open" | "lost";
	/** Hands a request for tools to the Showrun there. */
	send(
		path: string,
		body: string,
		signal: AbortSignal,
	): Promise<{ status: number; body: string }>;
};

export const DEFAULT_SIZE: ScreenSize = { width: 1600, height: 1000 };
const START_TIMEOUT_MS = 60_000;
const END_TIMEOUT_MS = 4000;
/** An agent that is gone leaves no screen behind. */
const IDLE_MS = 30 * 60_000;

/** The program behind the screen, which nobody else would end if Showrun crashed. */
export const SERVER_VARIABLE = "SHOWRUN_HIDDEN_SCREEN_SERVER";

type Showrun = { process: ChildProcess; url: string; token: string };
type Open = { screen: VirtualScreen; size: ScreenSize; showrun: Showrun };

export function createHiddenScreen({
	startShowrun,
	answers,
	env = process.env,
	startScreen = startVirtualScreen,
	idleMs = IDLE_MS,
}: {
	/** Starts this program again with these variables, connected for messages. */
	startShowrun(env: NodeJS.ProcessEnv): ChildProcess;
	answers: Omit<HiddenAnswers, "ready">;
	env?: NodeJS.ProcessEnv;
	startScreen?: typeof startVirtualScreen;
	idleMs?: number;
}): HiddenScreen {
	let opening: Promise<Open> | null = null;
	let open: Open | null = null;
	let isLost = false;
	/** Requests that are being answered, and the timer that runs while there are none. */
	let busy = 0;
	let idle: NodeJS.Timeout | undefined;

	/** Showrun ends first, because nothing can clean up after its screen is gone. */
	async function end({ screen, showrun: { process } }: Open) {
		const hasEnded = new Promise((resolve) => process.once("exit", resolve));
		if (process.connected) {
			process.disconnect();
			await Promise.race([hasEnded, wait(END_TIMEOUT_MS, null, { ref: false })]);
		}
		await screen.stop();
	}

	const rest = () => {
		clearTimeout(idle);
		if (!open || busy > 0) return;
		const unused = open;
		idle = setTimeout(() => void end(unused), idleMs);
		idle.unref?.();
	};

	function connect(screen: VirtualScreen) {
		return new Promise<Showrun>((resolve, reject) => {
			const process = startShowrun({
				...onScreen(env, screen.env),
				[SERVER_VARIABLE]: String(screen.pid ?? ""),
			});
			const fail = () => reject(new Error("Showrun could not start on the hidden screen."));
			const timer = setTimeout(fail, START_TIMEOUT_MS);
			process.once("error", fail);
			process.once("exit", () => {
				fail();
				// Without it, the screen is of no use.
				void screen.stop();
			});
			// It ends when nobody is there to hear from it.
			void screen.ended.then(() => process.connected && process.disconnect());
			answerThrough(process, {
				...answers,
				ready({ url, token }) {
					clearTimeout(timer);
					resolve({ process, url, token });
					return null;
				},
			});
		});
	}

	async function start(size: ScreenSize): Promise<Open> {
		const screen = await startScreen(size, env);
		try {
			const opened = { screen, size, showrun: await connect(screen) };
			void screen.ended.then(() => {
				if (open !== opened) return;
				open = null;
				isLost = true;
				clearTimeout(idle);
			});
			return opened;
		} catch (error) {
			await screen.stop();
			throw error;
		}
	}

	return {
		async open(size = DEFAULT_SIZE) {
			opening ??= (open ? Promise.resolve(open) : start(size)).finally(() => {
				opening = null;
			});
			open = await opening;
			isLost = false;
			rest();
			return { env: open.screen.env, size: open.size };
		},
		async close() {
			// Without waiting when it is open, because the app may be about to end.
			if (opening) await opening.catch(() => undefined);
			const last = open;
			const wasThere = last !== null || isLost;
			open = null;
			isLost = false;
			clearTimeout(idle);
			if (last) await end(last);
			return wasThere;
		},
		state: () => (open ? "open" : opening ? "opening" : isLost ? "lost" : "closed"),
		async send(path, body, signal) {
			if (!open) throw new Error("The hidden screen is closed.");
			const { url, token } = open.showrun;
			busy++;
			rest();
			try {
				const response = await fetch(new URL(path, url), {
					method: "POST",
					headers: {
						Authorization: `Bearer ${token}`,
						"Content-Type": "application/json",
						Accept: "application/json, text/event-stream",
					},
					body,
					signal,
				});
				return { status: response.status, body: await response.text() };
			} finally {
				busy--;
				rest();
			}
		},
	};
}
