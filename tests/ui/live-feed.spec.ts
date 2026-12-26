import { expect, type Page, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";

async function open(page: Page) {
	await installDesktopBridge(page);
	await page.goto("/tests/ui/live-feed.html");
	await page.waitForFunction(() => "liveFeedTests" in window);
}

test("a live picture is shown at once", async ({ page }) => {
	await open(page);
	const { errors, newAfterMs } = await page.evaluate(() => window.liveFeedTests.delay(0));
	expect(errors).toEqual([]);
	expect(newAfterMs).toBeLessThan(300);
});

test("for OBS, a live picture is 0.7 seconds late", async ({ page }) => {
	await open(page);
	const { errors, newAfterMs, oldUntilMs } = await page.evaluate(() =>
		window.liveFeedTests.delay(700),
	);
	expect(errors).toEqual([]);
	expect(oldUntilMs).toBeGreaterThan(550);
	expect(newAfterMs).toBeGreaterThan(650);
	expect(newAfterMs).toBeLessThan(1000);
});

for (const [name, delayMs] of [
	["at once", 0],
	["late", 700],
] as const) {
	test(`nothing that happens on hold is ever shown (${name})`, async ({ page }) => {
		await open(page);
		const { errors, whileHeld, drawnAfter, mostRed, widths } = await page.evaluate(
			(ms) => window.liveFeedTests.hold(ms),
			delayMs,
		);
		expect(errors).toEqual([]);
		expect(whileHeld).toBe(0);
		expect(drawnAfter).toBeGreaterThan(2);
		expect(mostRed).toBeLessThan(30);
		// A click in the meantime doesn't move the camera either.
		expect(Math.max(...widths) / Math.min(...widths)).toBeLessThan(1.01);
	});

	test(`the camera goes to a click and comes back (${name})`, async ({ page }) => {
		await open(page);
		const zoom = await page.evaluate((ms) => window.liveFeedTests.zoom(ms), delayMs);
		expect(zoom.errors).toEqual([]);
		// A late picture shows the click after the delay. The camera set off before that.
		expect(zoom.firstAfterMs).toBeLessThan(250);
		expect(zoom.closest).toBeGreaterThan(1.75);
		expect(zoom.backAfterMs).toBeGreaterThan(2000 + delayMs);
		expect(zoom.last).toBeCloseTo(1, 3);
		expect(zoom.isStillDrawing).toBe(false);
	});
}

test("nobody can read what is in a box, also when the window changes its size", async ({
	page,
}) => {
	await open(page);
	const seen = await page.evaluate(() => window.liveFeedTests.blur());
	expect(seen.errors).toEqual([]);
	expect(seen.before).toBeGreaterThan(150);
	expect(seen.beside).toBeGreaterThan(150);
	expect(seen.blurred).toBeLessThan(40);
	for (const contrast of seen.smaller) expect(contrast).toBeLessThan(40);
	expect(seen.after).toBeGreaterThan(150);
});

test("a camera gets the same picture, in its own size", async ({ page }) => {
	await open(page);
	const { errors, without, whileStill, sent, after } = await page.evaluate(() =>
		window.liveFeedTests.camera(),
	);
	expect(errors).toEqual([]);
	expect(without).toBe(0);
	// One is enough as long as nothing changes. A graphics card draws every one anyway.
	expect(whileStill).toBeGreaterThan(0);
	expect(whileStill).toBeLessThan(4);
	expect(sent.length).toBeGreaterThan(whileStill);
	expect(new Set(sent.map(({ width }) => width))).toEqual(new Set([320]));
	expect(sent[0].blue).toBeGreaterThan(200);
	expect(sent.at(-1)!.red).toBeGreaterThan(200);
	expect(after).toBeLessThanOrEqual(1);
});

for (const isInPicture of [true, false])
	test(`the system's pointer is found, or missed (in the picture: ${isInPicture})`, async ({
		page,
	}) => {
		await open(page);
		const { errors, isMissing } = await page.evaluate(
			(it) => window.liveFeedTests.findPointer(it),
			isInPicture,
		);
		expect(errors).toEqual([]);
		expect(isMissing).toBe(!isInPicture);
	});
