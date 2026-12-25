import { app, BrowserWindow } from "electron";
import type { LiveMeasure } from "../../src/shared/live";
import { clearPendingSelection, writePendingSelection } from "../agent/sharePicker";
import type { Terminal } from "../cli/terminal";
import {
	isLikelyLinuxWaylandSession,
	LINUX_PORTAL_SCREEN_SOURCE_ID,
} from "../ipc/register/sourceMapping";
import { setSelectedSource } from "../ipc/state";
import { openPage, PAGE_PREFERENCES } from "../windowPage";
import { findOwnWindow, keepDrawn } from "./hyprlandLive";
import type { Live } from "./live";
import { LIVE_TITLE } from "./liveWindow";

// "showrun live-check": how late the picture of live mode is on this computer,
// how much work it makes, and whether it goes on while nobody sees the window.

const TIME_CODE_TITLE = "Showrun time code";
/** What live mode should reach. */
const GOAL = { delayMs: 150, coreShare: 0.3 };

const [WARM_UP_MS, WORK_MS, READ_MS, AWAY_MS] = [2000, 6000, 5000, 8000];

export type LiveCheckParts = {
	live: Live;
	/** Showrun's own picker answers for the person, where it is set up. */
	hasSharePicker: boolean;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Seconds of work so far, for each of the programs that Showrun consists of. */
function workSoFar() {
	return new Map(
		app
			.getAppMetrics()
			.map((metric) => [
				metric.pid,
				{ type: metric.type, seconds: metric.cpu.cumulativeCPUUsage ?? 0 },
			]),
	);
}

/** How much of one core each kind of program needs meanwhile, without those left out. */
async function workDuring<T>(task: () => Promise<T>, leftOut: number[]) {
	const before = workSoFar();
	const startedAt = Date.now();
	const result = await task();
	const seconds = (Date.now() - startedAt) / 1000;
	const share: Record<string, number> = {};
	for (const [pid, { type, seconds: now }] of workSoFar()) {
		if (leftOut.includes(pid)) continue;
		share[type] = (share[type] ?? 0) + (now - (before.get(pid)?.seconds ?? 0)) / seconds;
	}
	return { result, share };
}

const sum = (share: Record<string, number>) =>
	Object.values(share).reduce((total, value) => total + value, 0);
const percent = (share: number) => `${Math.round(share * 100)}%`;
const ms = (value: number | null) => (value === null ? "unknown" : `${Math.round(value)} ms`);

function describe({ picturesPerSecond, delayMs, readable }: LiveMeasure) {
	const pictures = `${picturesPerSecond.toFixed(1)} pictures a second`;
	return readable
		? `${pictures}, usually ${ms(delayMs.usual)} old, at worst ${ms(delayMs.slow)}`
		: `${pictures}, and none that could be read`;
}

export async function checkLive({ live, hasSharePicker }: LiveCheckParts, terminal: Terminal) {
	const isWayland = process.platform === "linux" && isLikelyLinuxWaylandSession(process.env);
	const usesHyprland = isWayland && Boolean(process.env.HYPRLAND_INSTANCE_SIGNATURE);

	/** Chooses a window of Showrun to share, or has the person choose it. */
	async function choose(window: BrowserWindow, title: string) {
		if (!isWayland) {
			return { id: window.getMediaSourceId(), name: title, sourceType: "window" as const };
		}
		const address = usesHyprland && hasSharePicker ? await findOwnWindow(title) : null;
		if (address) writePendingSelection({ kind: "window", address });
		else terminal.say(`→ Choose the window "${title}" in the list that opens.`);
		return { id: LINUX_PORTAL_SCREEN_SOURCE_ID, name: title, sourceType: "window" as const };
	}

	const timeCode = new BrowserWindow({
		width: 1280,
		height: 720,
		title: TIME_CODE_TITLE,
		webPreferences: { ...PAGE_PREFERENCES, backgroundThrottling: false },
	});
	timeCode.on("page-title-updated", (event) => event.preventDefault());
	try {
		await openPage(timeCode, "live-time-code");
		await wait(WARM_UP_MS);
		const { gpu_compositing: compositing, webgl } = app.getGPUFeatureStatus();
		terminal.say(`Graphics card: windows ${compositing}, pictures ${webgl}`);
		terminal.say("Measuring. This takes about a minute.");
		const others = [timeCode.webContents.getOSProcessId()];
		const { share: idle } = await workDuring(() => wait(WORK_MS / 2), others);

		setSelectedSource(await choose(timeCode, TIME_CODE_TITLE));
		const window = live.open({ isCheck: true });
		window.show();
		const ask = <T>(code: string) =>
			window.webContents.executeJavaScript(`showrunLiveCheck.${code}`) as Promise<T>;
		await untilReady(window);
		await wait(WARM_UP_MS);

		const work = await workDuring(() => ask<LiveMeasure>(`drawing(${WORK_MS}, false)`), others);
		const drawn = await ask<LiveMeasure>(`drawing(${READ_MS}, true)`);
		terminal.say(`Showrun's picture: ${describe(drawn)}`);
		terminal.say(
			`One drawing: usually ${ms(work.result.drawingMs.usual)}, at worst ${ms(work.result.drawingMs.slow)}`,
		);
		const extra = sum(work.share) - sum(idle);
		const parts = Object.entries(work.share).map(
			([type, share]) => `${type} ${percent(share - (idle[type] ?? 0))}`,
		);
		terminal.say(`Work: ${percent(extra)} of one core (${parts.join(", ")})`);

		const source = JSON.stringify(await choose(window, LIVE_TITLE));
		await ask(`outside(${source})`);
		await wait(WARM_UP_MS);
		const seen = await ask<LiveMeasure>(`watching(${READ_MS})`);
		terminal.say(`What a call gets: ${describe(seen)}`);

		if (process.stdout.isTTY) {
			const away = async (what: string) => {
				terminal.say(
					`→ Go to another workspace now, or cover both windows. Come back after ${AWAY_MS / 1000 + 5} seconds.`,
				);
				await wait(5000);
				terminal.say(`${what}: ${describe(await ask(`watching(${AWAY_MS})`))}`);
			};
			await away("While nobody sees the window");
			if (usesHyprland) {
				const kept = await keepDrawn(LIVE_TITLE);
				if ("command" in kept) {
					terminal.say(`Hyprland took: ${kept.command}`);
					await wait(5000);
					await away("The same, with Hyprland's exception for this window");
				} else terminal.say(`Hyprland didn't take the exception. ${kept.refusal}`);
			}
		}

		const { usual } = seen.delayMs;
		const isFast = usual !== null && usual <= GOAL.delayMs;
		const isLight = extra <= GOAL.coreShare;
		terminal.say(
			[
				`${isFast ? "✓" : "✗"} The goal is at most ${GOAL.delayMs} ms, and it is ${ms(usual)}.`,
				`${isLight ? "✓" : "✗"} The goal is at most ${percent(GOAL.coreShare)} of one core, and it is ${percent(extra)}.`,
			].join("\n"),
		);
	} finally {
		if (usesHyprland && hasSharePicker) clearPendingSelection();
		live.close();
		if (!timeCode.isDestroyed()) timeCode.destroy();
	}
}

/** Until the Live window shows its picture. Someone may have to choose something first. */
async function untilReady(window: BrowserWindow) {
	const until = Date.now() + 60_000;
	while (Date.now() < until) {
		if (window.isDestroyed()) throw new Error("The Live window was closed.");
		const state = await window.webContents
			.executeJavaScript(
				`window.showrunLiveCheck ? "ready" : (document.querySelector("[role=alert]")?.textContent ?? "")`,
			)
			.catch(() => "");
		if (state === "ready") return;
		if (state) throw new Error(state);
		await wait(200);
	}
	throw new Error("Live mode didn't start.");
}
