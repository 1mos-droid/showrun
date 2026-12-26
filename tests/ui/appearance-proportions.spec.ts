import { expect, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";

for (const width of [1440, 320]) {
	test(`the appearance choice fits and is kept at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 900 });
		await installDesktopBridge(page);
		await page.goto("/?windowType=editor");
		const openSettings = page
			.getByRole("navigation", { name: "Editor tools", exact: true })
			.getByRole("button", { name: "Settings", exact: true });
		await openSettings.click();
		const settings = page.getByRole("dialog", { name: "Settings", exact: true });
		const picker = settings.getByRole("grid", { name: "Appearance", exact: true });
		const choice = (name: string) => picker.getByRole("row", { name, exact: true });
		await expect(picker.getByRole("row")).toHaveCount(3);
		for (const theme of ["Light", "Dark"]) {
			await choice(theme).click();
			await expect(choice(theme)).toHaveAttribute("aria-selected", "true");
			await expect(page.locator("html")).toHaveAttribute("data-theme", theme.toLowerCase());
			const panel = settings.getByRole("tabpanel");
			expect(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
		}
		await choice("System").focus();
		await page.keyboard.press("Space");
		await expect(choice("System")).toHaveAttribute("aria-selected", "true");
		for (const colorScheme of ["dark", "light"] as const) {
			await page.emulateMedia({ colorScheme });
			await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
		}
		await page.keyboard.press("Escape");
		await openSettings.click();
		await expect(choice("System")).toHaveAttribute("aria-selected", "true");
	});
}
