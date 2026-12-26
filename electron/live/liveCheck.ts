import { app, BrowserWindow } from "electron";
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

const [WARM_UP_MS, MEASURE_MS, AWAY_MS] = [2000, 6000, 8000];

export type LiveCheckParts = {
	live: Live;
	/** Showrun's own picker answers for the person, where it is set up. */
	hasSharePicker: boolean;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const percent = (share: number) => `${Math.round(share * 100)}%`;

/** How much of one core Showrun needs, without the window that is shared. */
async function measureWork(leftOut: number) {
	const secondsSoFar = () =>
		app
			.getAppMetrics()
			.filter(({ pid }) => pid !== leftOut)
			.reduce((sum, { cpu }) => sum + (cpu.cumulativeCPUUsage ?? 0), 0);
	const before = secondsSoFar();
	await wait(MEASURE_MS);
	return ((secondsSoFar() - before) * 1000) / MEASURE_MS;
}

function describe(ages: (number | null)[], ms: number) {
	const known = ages.filter((age) => age !== null).sort((one, other) => one - other);
	const usual = known[Math.floor(known.length / 2)];
	const slow = known[Math.floor(known.length * 0.95)];
	const count = `${((ages.length * 1000) / ms).toFixed(1)} pictures a second`;
	const text = known.length
		? `${count}, usually ${usual} ms old, at worst ${slow} ms`
		: `${count}, and none that could be read`;
	return { usual, text };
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
		terminal.say("Measuring. This takes about half a minute.");
		const shared = timeCode.webContents.getOSProcessId();
		const idle = await measureWork(shared);

		setSelectedSource(await choose(timeCode, TIME_CODE_TITLE));
		const window = live.openForCheck();
		const ask = <T>(code: string) =>
			window.webContents.executeJavaScript(`showrunLiveCheck.${code}`) as Promise<T>;
		const look = async (ms: number) =>
			describe(await ask<(number | null)[]>(`agesDuring(${ms})`), ms);
		await untilReady(window);
		await wait(WARM_UP_MS);
		const work = (await measureWork(shared)) - idle;

		await ask(`watch(${JSON.stringify(await choose(window, LIVE_TITLE))})`);
		await wait(WARM_UP_MS);
		const { usual, text } = await look(MEASURE_MS);
		terminal.say(`What a call gets: ${text}`);

		if (process.stdout.isTTY) {
			const away = async (what: string) => {
				terminal.say(
					`→ Go to another workspace now, or cover both windows. Come back after ${AWAY_MS / 1000 + 5} seconds.`,
				);
				await wait(5000);
				terminal.say(`${what}: ${(await look(AWAY_MS)).text}`);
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

		const mark = (isGood: boolean) => (isGood ? "✓" : "✗");
		terminal.say(
			`${mark(usual <= GOAL.delayMs)} The goal is at most ${GOAL.delayMs} ms, and it is ${usual ?? "unknown"} ms.\n` +
				`${mark(work <= GOAL.coreShare)} The goal is at most ${percent(GOAL.coreShare)} of one core, and it is ${percent(work)}.`,
		);
	} finally {
		if (usesHyprland && hasSharePicker) clearPendingSelection();
		live.stop();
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
