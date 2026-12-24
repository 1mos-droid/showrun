import { expect, type Page, test } from "@playwright/test";
import type { AgentStepsFile } from "../../src/shared/agentSteps";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

// An agent has just recorded a demo of six seconds, and waited in between.

const click = (id: string, pressMs: number) => ({
	id,
	action: "click" as const,
	at: { cx: 0.5, cy: 0.5 },
	startMs: pressMs - 100,
	endMs: pressMs + 50,
	pressMs,
});
const take: AgentStepsFile = {
	version: 2,
	target: { kind: "screen", name: "Screen 1" },
	labelsRead: true,
	steps: [click("first", 500), click("second", 5000)],
};
const STILL = [{ startMs: 700, endMs: 4800 }];

declare global {
	interface Window {
		/** Tells the editor when the picture stood still. */
		answerStill(): void;
	}
}

/** Opens a new recording. `?waits=off` stands for someone who turned the cutting off. */
async function openTake(page: Page, file: AgentStepsFile | null = take, search = "") {
	await installDesktopBridge(page, "filmstrip.mp4");
	await installDesktopBridgeOverrides(
		page,
		({ file, still }) => {
			const key = "recordly.editor.preferences.v2";
			const get = window.electronAPI.getAppSetting;
			const answer = Promise.withResolvers<void>();
			window.answerStill = () => answer.resolve();
			if (new URLSearchParams(location.search).get("still") !== "late") answer.resolve();
			Object.assign(window.electronAPI, {
				getAppSetting: (name: string) => {
					if (name !== key) return get(name);
					const isOff = new URLSearchParams(location.search).get("waits") === "off";
					return JSON.parse(
						localStorage.getItem(key) ?? (isOff ? '{"autoCutWaiting":false}' : "{}"),
					);
				},
				getCurrentRecordingSession: async () => ({
					success: true,
					session: { videoPath: "/recordings/capture-1.mp4" },
				}),
				getLocalMediaUrl: async () => ({
					success: true,
					url: `${location.origin}/tests/ui/fixtures/filmstrip.mp4`,
				}),
				getCursorTelemetry: async () => ({
					success: true,
					samples: [
						{ timeMs: 0, cx: 0.5, cy: 0.5, interactionType: "move" },
						{ timeMs: 500, cx: 0.5, cy: 0.5, interactionType: "click" },
						{ timeMs: 550, cx: 0.5, cy: 0.5, interactionType: "mouseup" },
						{ timeMs: 5000, cx: 0.5, cy: 0.5, interactionType: "click" },
						{ timeMs: 5050, cx: 0.5, cy: 0.5, interactionType: "mouseup" },
						{ timeMs: 5900, cx: 0.5, cy: 0.5, interactionType: "move" },
					],
				}),
				takeSteps: {
					load: async () => structuredClone(file),
					read: async () => structuredClone(file),
					still: async () => {
						await answer.promise;
						return still;
					},
				},
			});
		},
		{ file, still: STILL },
	);
	await page.goto(`/?windowType=editor${search}`);
	await expect(clips(page).first()).toBeVisible({ timeout: 20_000 });
}

const clips = (page: Page) => page.locator('[data-timeline-item][data-variant="clip"]');
/** Where the clips and zooms are, in milliseconds. */
const spans = (page: Page, variant: "clip" | "zoom") =>
	page
		.locator(`[data-variant="${variant}"]`)
		.evaluateAll((items) =>
			items.map(({ dataset }) => [Number(dataset.startMs), Number(dataset.endMs)]),
		);
const message = (page: Page) => page.getByText(/^Cut .* of waiting$/);

test("an agent's new recording loses its waiting time, and keeps its zooms", async ({ page }) => {
	await openTake(page);
	await expect(message(page)).toBeVisible({ timeout: 15_000 });
	// Long enough to see what the first click did, and to see the second one come.
	expect(await spans(page, "clip")).toEqual([
		[0, 1600],
		[1600, 3100],
	]);
	const zooms = await spans(page, "zoom");
	expect(zooms.length).toBeGreaterThan(0);
	for (const [startMs, endMs] of zooms) {
		expect(startMs).toBeLessThan(endMs);
		expect(endMs).toBeLessThanOrEqual(3100);
	}
	await page.keyboard.press("Meta+z");
	await expect(clips(page)).toHaveCount(1);
	await page.keyboard.press("Meta+Shift+z");
	await expect(clips(page)).toHaveCount(2);
});

test("turning it off brings the waiting time back, and stays off", async ({ page }) => {
	test.setTimeout(60_000);
	await openTake(page);
	await expect(message(page)).toBeVisible({ timeout: 15_000 });
	const toast = page.locator("[data-sonner-toast], .toast").filter({ has: message(page) });
	await toast.getByRole("button", { name: "Turn off" }).click();
	await expect(clips(page)).toHaveCount(1);
	expect(await spans(page, "clip")).toEqual([[0, 6000]]);
	await page.reload();
	await expect(clips(page).first()).toBeVisible({ timeout: 20_000 });
	await page.waitForTimeout(1500);
	await expect(clips(page)).toHaveCount(1);
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
	await dialog.getByRole("tab", { name: "Motion", exact: true }).click();
	const automatic = dialog.getByRole("switch", { name: "Automatically cut waiting time" });
	await expect(automatic).not.toBeChecked();
	await automatic.press("Space");
	await expect(automatic).toBeChecked();
});

test("whoever starts editing keeps the whole recording", async ({ page }) => {
	await openTake(page, take, "&still=late");
	await expect(page.locator('[data-variant="zoom"]').first()).toBeVisible();
	const clip = await clips(page).first().boundingBox();
	const row = await page.locator('[data-timeline-row="row-clip"]').boundingBox();
	if (!clip || !row) throw new Error("There is no timeline.");
	// Just above the clips, a click moves the playhead.
	await page.mouse.click(clip.x + clip.width / 2, row.y - 8);
	await page.getByRole("button", { name: /^Split Clip \(/ }).click();
	await expect(clips(page)).toHaveCount(2);
	const before = await spans(page, "clip");
	await page.evaluate(() => window.answerStill());
	await page.waitForTimeout(1000);
	expect(await spans(page, "clip")).toEqual(before);
	await expect(message(page)).toHaveCount(0);
});

test("a recording by hand stays whole", async ({ page }) => {
	await openTake(page, { ...take, clicksOnly: true, target: undefined });
	await expect(page.locator('[data-variant="zoom"]').first()).toBeVisible();
	await page.waitForTimeout(1000);
	await expect(clips(page)).toHaveCount(1);
	// The list of steps offers the same.
	await page.getByRole("radio", { name: "Steps" }).click();
	const panel = page.getByRole("region", { name: "Steps" });
	await expect(panel.getByText("2.9 sec of waiting")).toBeVisible();
	await panel.getByRole("button", { name: "Cut out" }).click();
	await expect(clips(page)).toHaveCount(2);
	await expect(panel.getByText("of waiting")).toHaveCount(0);
	await page.getByRole("button", { name: "Undo", exact: true }).last().click();
	await expect(clips(page)).toHaveCount(1);
});
