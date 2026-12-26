import { expect, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";

for (const theme of ["light", "dark"]) {
	test(`the settings scroll without a persistent scrollbar in ${theme} mode`, async ({
		page,
	}) => {
		await installDesktopBridge(page);
		await page.addInitScript((theme) => localStorage.setItem("recordly.theme", theme), theme);
		await page.setViewportSize({ width: 1000, height: 700 });
		await page.goto("/?windowType=editor");
		const settings = page.locator("aside [data-scroll-shadow-mode]");
		await expect(settings).toHaveCSS("scrollbar-width", "none", { timeout: 20000 });
		await expect(settings).toHaveCSS("scrollbar-gutter", "auto");
		// The middle belongs to the wallpaper gallery, which scrolls by itself.
		await settings.hover({ position: { x: 8, y: 80 } });
		await page.mouse.wheel(0, 500);
		await expect.poll(() => settings.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
	});
}
