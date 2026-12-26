import { expect, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";

const ROUND = /^(round|superellipse\(1\))$/;

test("the app has small round corners, and only boxes of the video are squircles", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await page.goto("/?windowType=editor");
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	const settings = page.getByRole("dialog", { name: "Settings", exact: true });
	await expect(settings).toHaveCSS("corner-top-left-shape", ROUND);
	await expect(settings).not.toHaveCSS("border-top-left-radius", "0px");
	await expect(settings.locator(".switch__control:visible").first()).toHaveCSS(
		"corner-top-left-shape",
		ROUND,
	);
	// A caption or a note gets its radius this way, and the export draws a squircle.
	const box = await page.evaluate(() => {
		const box = document.createElement("div");
		box.style.borderRadius = "calc(10px * var(--recordly-corner-radius-scale, 1))";
		document.body.append(box);
		const style = getComputedStyle(box);
		const shape = style.getPropertyValue("corner-top-left-shape");
		return { shape, radius: style.borderTopLeftRadius };
	});
	expect(box.shape).toMatch(/^(squircle|superellipse\(2\))$/);
	expect(Number.parseFloat(box.radius)).toBeCloseTo(18.4, 1);
});
