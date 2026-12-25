import { expect, type Page, test } from "@playwright/test";
import type { LiveOrder, LiveStatus } from "../../src/shared/live";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

declare global {
	interface Window {
		live: { orders: LiveOrder[]; send(changes: Partial<LiveStatus>): void };
	}
}

/** Opens a page of Showrun next to a stand-in for the main process. */
async function open(page: Page, windowType: string, first: Partial<LiveStatus> = {}) {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(
		page,
		(changes) => {
			const listeners = new Set<(status: LiveStatus) => void>();
			let status: LiveStatus = {
				phase: "off",
				sourceName: "",
				shares: 0,
				isSourceGone: false,
				isHeld: false,
				onAirSinceMs: null,
				options: { savesTake: true, isForObs: false },
				keys: {},
				...changes,
			};
			window.live = {
				orders: [],
				send(next) {
					status = { ...status, ...next };
					for (const listener of listeners) listener(status);
				},
			};
			window.electronAPI.live = {
				...window.electronAPI.live,
				async order(order) {
					if (order.do !== "status") window.live.orders.push(order);
					return status;
				},
				onStatus(callback) {
					listeners.add(callback);
					return () => listeners.delete(callback);
				},
			};
		},
		first,
	);
	await page.goto(`/?windowType=${windowType}`);
}

const orders = (page: Page) => page.evaluate(() => window.live.orders.splice(0));

test("Home offers to go live, next to a new recording", async ({ page }) => {
	await open(page, "editor");
	await page.getByRole("button", { name: "Home", exact: true }).click();
	const goLive = page.getByRole("button", { name: "Go live" });
	await goLive.click();
	expect(await orders(page)).toEqual([{ do: "start" }]);
	// It lies on the record tile, which has to stay a button of its own.
	const [tile, button] = await Promise.all([
		page.getByRole("button", { name: /Record new/ }).boundingBox(),
		goLive.boundingBox(),
	]);
	expect(button!.y).toBeGreaterThan(tile!.y);
	expect(button!.y + button!.height).toBeLessThan(tile!.y + tile!.height - 32);
});

test("the recording bar has something chosen, and then shows it", async ({ page }) => {
	await open(page, "hud-overlay");
	await expect(page.getByRole("button", { name: "Record", exact: true })).toBeVisible();
	await page.evaluate(() => {
		window.electronAPI.pickCaptureTarget = async () => ({
			success: true,
			source: { id: "window:7:0", name: "Taskbook" } as ProcessedDesktopSource,
		});
		window.live.send({ phase: "choosing" });
	});
	await expect.poll(() => orders(page)).toEqual([{ do: "share" }]);
	await page.evaluate(() => window.live.send({ phase: "opening" }));
	await expect(page.getByText("Opening the Live window…")).toBeVisible();
});

test("without a choice, live mode ends before it began", async ({ page }) => {
	await open(page, "hud-overlay");
	await expect(page.getByRole("button", { name: "Record", exact: true })).toBeVisible();
	await page.evaluate(() => {
		window.electronAPI.pickCaptureTarget = async () => ({ success: false, canceled: true });
		window.live.send({ phase: "choosing" });
	});
	await expect.poll(() => orders(page)).toEqual([{ do: "stop" }]);
});

test("the bar goes on air, holds, says when the window is gone, and stops", async ({ page }) => {
	await open(page, "hud-overlay", { phase: "ready", sourceName: "Taskbook", shares: 1 });
	await expect(page.getByText("Taskbook").first()).toBeVisible();
	await page.getByRole("button", { name: "Go on air" }).click();
	expect(await orders(page)).toEqual([{ do: "goOnAir" }]);

	await page.evaluate(() =>
		window.live.send({ phase: "onAir", onAirSinceMs: Date.now() - 3_725_000 }),
	);
	await expect(page.getByText("On air", { exact: true })).toBeVisible();
	await expect(page.getByRole("timer")).toHaveText("1:02:05");
	await page.getByRole("button", { name: "Hold the picture" }).click();
	expect(await orders(page)).toEqual([{ do: "hold", isHeld: true }]);

	await page.evaluate(() => window.live.send({ isHeld: true, isSourceGone: true }));
	await expect(page.getByText("On hold", { exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "Choose again" })).toBeVisible();
	await page.getByRole("button", { name: "Stop live mode" }).click();
	expect(await orders(page)).toEqual([{ do: "stop" }]);
});
