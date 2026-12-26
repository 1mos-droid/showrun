import { expect, type Page } from "@playwright/test";
import { installDesktopBridge } from "./bridge";

export async function openFilm(page: Page) {
	await installDesktopBridge(page, "filmstrip.mp4");
	await page.goto("/?windowType=editor");
	await expect(page.locator("[data-preview-overlay]")).toBeVisible({ timeout: 20000 });
}

/** Adds a note at the playhead, and makes it something else than text if asked. */
export async function addAnnotation(page: Page, type = "Text") {
	await page.getByRole("button", { name: "Add", exact: true }).click();
	await page.getByRole("menuitem", { name: "Annotation", exact: true }).click();
	if (type !== "Text")
		await page
			.getByRole("grid", { name: "Annotation type" })
			.getByRole("row", { name: type, exact: true })
			.click();
	// Above the timeline, the preview would show the moment under the mouse.
	await page.mouse.move(0, 0);
	const item = page.locator("[data-annotation-id]").last();
	await expect(item).toBeVisible();
	return item;
}
