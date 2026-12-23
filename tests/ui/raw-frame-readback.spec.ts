import { expect, test } from "@playwright/test";

type Checks = {
	checkRoute(
		composite: boolean,
		wallpaper?: string,
	): Promise<{
		webgl: boolean;
		wrongBytes: number;
		uprightBytes: number;
		nextFrameBytes: number;
		corner: number[];
	}>;
	checkStaging(): Promise<number>;
};

test.beforeEach(async ({ page }) => {
	await page.goto("/tests/ui/raw-frame-readback.html");
	await expect(page.locator("body")).toHaveAttribute("data-ready", "true");
});

for (const route of ["WebGL", "annotation composite"]) {
	test(`${route} frames reach FFmpeg bottom row first and unchanged`, async ({ page }) => {
		const composite = route !== "WebGL";
		const result = await page.evaluate(
			(input) => (window as unknown as Checks).checkRoute(input),
			composite,
		);
		expect(result.webgl).toBe(!composite);
		expect(result.wrongBytes).toBe(0);
		// The picture differs top to bottom, so an unflipped frame is detectable.
		expect(result.uprightBytes).toBeGreaterThan(1000);
		expect(result.nextFrameBytes).toBe(0);
	});
}

test("staging decoded frames on the GPU or the CPU renders the same picture", async ({ page }) => {
	expect(await page.evaluate(() => (window as unknown as Checks).checkStaging())).toBe(0);
});

test("a see-through wallpaper ends up on black, with and without a composite", async ({ page }) => {
	const [plain, composite] = await page.evaluate(async () => {
		const { checkRoute } = window as unknown as Checks;
		const wallpaper = "rgba(255, 0, 0, 0.5)";
		return [await checkRoute(false, wallpaper), await checkRoute(true, wallpaper)];
	});
	expect(plain).toMatchObject({ webgl: true, wrongBytes: 0 });
	expect(composite).toMatchObject({ webgl: false, wrongBytes: 0 });
	// Half of 255, less a little of the video's shadow.
	expect(plain.corner[0]).toBeGreaterThan(110);
	expect(plain.corner[0]).toBeLessThan(130);
});
