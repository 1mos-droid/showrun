import { expect, test } from "@playwright/test";

test("a GIF shows its pictures in order, exactly and as long as they should stay", async ({
	page,
}) => {
	await page.goto("/tests/ui/gif-streaming.html");
	await page.getByRole("button", { name: "Encode pictures" }).click();
	await expect(page.locator("#result")).toContainText('"pictures"', { timeout: 20000 });
	const { gif, pictures } = JSON.parse(await page.locator("#result").innerText());
	expect(gif.frames).toHaveLength(24);
	expect(gif.frames.map(({ hash }: { hash: number }) => hash)).toEqual(pictures);
	expect(gif.frames.every(({ duration }: { duration: number }) => duration === 40_000)).toBe(
		true,
	);
	// JSON has no infinity.
	expect(gif.loop).toBeNull();
	expect(gif.header).toBe("GIF89a");
	expect(gif.trailer).toBe(0x3b);
});

test("real video rendering exports a complete GIF without emitting 100%", async ({ page }) => {
	await page.route("**/tests/ui/wasm/web-demuxer.wasm", (route) =>
		route.fulfill({
			path: "public/wasm/web-demuxer.wasm",
			contentType: "application/wasm",
		}),
	);
	await page.goto("/tests/ui/gif-streaming.html");
	await page.getByRole("button", { name: "Export video" }).click();
	await expect(page.locator("#result")).not.toHaveText("working", { timeout: 25000 });
	const result = JSON.parse(await page.locator("#result").innerText());
	expect(result.error).toBeUndefined();
	expect(result.gif.frames).toHaveLength(90);
	expect(result.totalFrames).toBe(90);
	expect(
		result.gif.frames.every(
			(frame: { width: number; height: number }) =>
				frame.width === 160 && frame.height === 90,
		),
	).toBe(true);
	// 90 frames at 15 per second are six seconds.
	const length = result.gif.frames.reduce(
		(sum: number, frame: { duration: number }) => sum + frame.duration,
		0,
	);
	expect(length).toBe(6_000_000);
	expect(result.gif.trailer).toBe(0x3b);
	expect(result.percentages.length).toBeGreaterThan(10);
	expect(result.percentages.every((value: number) => value >= 0 && value <= 95)).toBe(true);
	expect(result.percentages).toEqual(
		[...result.percentages].sort((a: number, b: number) => a - b),
	);
	expect(result.phases.at(-1)).toBe("finalizing");
});

test("sample seek preserves full-decode pixels and export/source/cursor timestamps", async ({
	page,
}) => {
	await page.route("**/tests/ui/wasm/web-demuxer.wasm", (route) =>
		route.fulfill({ path: "public/wasm/web-demuxer.wasm", contentType: "application/wasm" }),
	);
	await page.goto("/tests/ui/gif-streaming.html");
	await page.getByRole("button", { name: "Compare sample decode" }).click();
	await expect(page.locator("#result")).not.toHaveText("working", { timeout: 25000 });
	const result = JSON.parse(await page.locator("#result").innerText());
	expect(result.error).toBeUndefined();
	expect(result.completeFrameCount).toBe(90);
	expect(result.sample).toHaveLength(60);
	for (let index = 0; index < result.sample.length; index++) {
		const actual = result.sample[index];
		const expected = result.expected[index];
		expect(actual.hash).toBe(expected.hash);
		expect(actual.exportTimestampUs).toBe(expected.exportTimestampUs);
		expect(actual.sourceTimestampMs).toBeCloseTo(expected.sourceTimestampMs, 6);
		expect(actual.cursorTimestampMs).toBeCloseTo(expected.cursorTimestampMs, 6);
	}
	expect(
		new Set(result.sample.map((frame: { hash: number }) => frame.hash)).size,
	).toBeGreaterThan(1);
	expect(result.sample[0].exportTimestampUs).toBeCloseTo(1_000_000, 6);
	expect(result.sample[0].sourceTimestampMs).toBe(1000);
	expect(result.sample.at(-1).exportTimestampUs).toBeCloseTo((74 * 1_000_000) / 15);
});
