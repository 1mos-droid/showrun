import { expect, type Page, test } from "@playwright/test";
import type { AgentStep, AgentStepsFile } from "../../src/shared/agentSteps";
import type { GuideFiles } from "../../src/shared/exportFolder";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

declare global {
	interface Window {
		/** What this test's main process was asked for. */
		saved: {
			asked: { name: string; title: string }[];
			/** Where the person wants to save. Null when they change their mind. */
			parent: string | null;
			guides: { folder: string; files: GuideFiles }[];
			opened: string[];
			gifs: { path: string; data: ArrayBuffer }[];
		};
	}
}

const click = (id: string, label: string, startMs: number, more: Partial<AgentStep> = {}) => ({
	id,
	action: "click" as const,
	label,
	at: { cx: 0.5, cy: 0.5 },
	box: { x: 0.4, y: 0.45, width: 0.2, height: 0.1 },
	startMs,
	endMs: startMs + 100,
	...more,
});
const chapter = (id: string, note: string, startMs: number) => ({
	id,
	action: "chapter" as const,
	note,
	startMs,
	endMs: startMs,
});
const take: AgentStepsFile = {
	version: 2,
	labelsRead: true,
	steps: [
		chapter("one", "Make a project", 0),
		click("open", "New project", 300, { note: "Opens the form." }),
		{ id: "name", action: "type", text: "Website", startMs: 500, endMs: 600 },
		chapter("two", "Look at it", 1000),
		click("look", "Website", 1300),
	],
};

async function openEditor(page: Page, file: AgentStepsFile | null = take, editor: object = {}) {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(
		page,
		({ file, editor }) => {
			window.saved = { asked: [], parent: "/home/me", guides: [], opened: [], gifs: [] };
			Object.assign(window.electronAPI, {
				loadCurrentProjectFile: async () => ({
					success: true,
					path: "/projects/demo.showrun",
					project: {
						version: 2,
						projectId: "demo",
						videoPath: `${location.origin}/tests/ui/fixtures/preview.mp4`,
						editor,
					},
				}),
				takeSteps: {
					load: async () => file,
					read: async () => file,
					still: async () => [],
				},
				exportFolder: {
					choose: async (name: string, title: string) => {
						const { asked, parent } = window.saved;
						asked.push({ name, title });
						return parent && `${parent}/${name}`;
					},
					saveGuide: async (folder: string, files: GuideFiles) => {
						window.saved.guides.push({ folder, files });
						return `${folder}/guide.html`;
					},
					openGuide: async (guide: string) => {
						window.saved.opened.push(guide);
					},
				},
				writeExportedVideoToPath: async (data: ArrayBuffer, path: string) => {
					window.saved.gifs.push({ path, data });
					return { success: true, path };
				},
			});
		},
		{
			file,
			editor: {
				clipRegions: [{ id: "clip-1", startMs: 0, endMs: 1600, speed: 1 }],
				padding: 0,
				...editor,
			},
		},
	);
	await page.goto("/?windowType=editor");
	await expect(page.getByRole("button", { name: "Rename project" })).toHaveText("demo", {
		timeout: 20_000,
	});
}

const menu = (page: Page) => page.getByRole("dialog", { name: /Publish|Export/ });
async function openMenu(page: Page) {
	await page.getByRole("button", { name: /^(Publish|Export)$/ }).click();
	await menu(page).getByRole("row", { name: "Save to device" }).click();
	await expect(menu(page).getByRole("grid", { name: "Format" })).toBeVisible();
}
const card = (page: Page) => page.getByRole("region", { name: "Export" });

/** The color of a picture at a place, in fractions of its size. */
function colorAt(page: Page, data: string, x: number, y: number) {
	return page.evaluate(
		async ({ data, x, y }) => {
			const image = new Image();
			image.src = `data:image/jpeg;base64,${data}`;
			await image.decode();
			const canvas = document.createElement("canvas");
			[canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight];
			const context = canvas.getContext("2d");
			if (!context) throw new Error("No canvas");
			context.drawImage(image, 0, 0);
			const [red, green, blue] = context.getImageData(
				Math.round(x * canvas.width),
				Math.round(y * canvas.height),
				1,
				1,
			).data;
			return { red, green, blue };
		},
		{ data, x, y },
	);
}

test("a written guide shows each step of the finished video", async ({ page }) => {
	await openEditor(page);
	await openMenu(page);
	await menu(page).getByRole("row", { name: "Guide" }).click();
	await expect(menu(page).getByText("Every step with its picture and your notes")).toBeVisible();
	await menu(page).getByRole("button", { name: "Export guide" }).click();

	await expect(card(page).getByText("Export complete")).toBeVisible({ timeout: 30_000 });
	await expect(card(page).getByText("demo guide")).toBeVisible();
	const { asked, guides } = await page.evaluate(() => window.saved);
	expect(asked).toEqual([{ name: "demo guide", title: "Choose where to save the guide" }]);
	expect(guides).toHaveLength(1);
	const [{ folder, files }] = guides;
	expect(folder).toBe("/home/me/demo guide");
	expect(files.markdown).toBe(`# demo

## Make a project

1. **Click “New project”**

   Opens the form.

   ![Click “New project”](images/step-01.jpg)

2. **Type “Website”**

## Look at it

1. **Click “Website”**

   ![Click “Website”](images/step-02.jpg)

## The result

![The result](images/result.jpg)
`);
	expect(files.html.match(/<img /g)).toHaveLength(3);
	expect(files.pictures.map(({ name }) => name)).toEqual([
		"step-01.jpg",
		"step-02.jpg",
		"result.jpg",
	]);
	const [first, , result] = files.pictures;
	expect(Math.max(first.width, first.height)).toBe(1600);
	// The mark goes around the button with some space, so its edge is just outside of the box.
	const isCobalt = ({ red, green, blue }: { red: number; green: number; blue: number }) =>
		blue > 190 && blue - red > 100 && blue - green > 60;
	const edge = 0.4 - 24 / first.width;
	expect(isCobalt(await colorAt(page, first.data, edge, 0.5))).toBe(true);
	expect(isCobalt(await colorAt(page, result.data, edge, 0.5))).toBe(false);

	await card(page).getByRole("button", { name: "Open" }).click();
	expect(await page.evaluate(() => window.saved.opened)).toEqual([
		"/home/me/demo guide/guide.html",
	]);
});

test("the steps panel makes a guide, too, and changing one's mind changes nothing", async ({
	page,
}) => {
	await openEditor(page);
	await page.getByRole("radio", { name: "Steps" }).click();
	const create = page.getByRole("region", { name: "Steps" }).getByRole("button", {
		name: "Create…",
	});
	await page.evaluate(() => {
		window.saved.parent = null;
	});
	await create.click();
	await expect.poll(() => page.evaluate(() => window.saved.asked.length)).toBe(1);
	await expect(card(page)).toBeHidden();

	await page.evaluate(() => {
		window.saved.parent = "/home/me";
	});
	await create.click();
	await expect(card(page).getByText("Export complete")).toBeVisible({ timeout: 30_000 });
	expect(await page.evaluate(() => window.saved.guides.length)).toBe(1);
});

test("every chapter can be a GIF of its own", async ({ page }) => {
	test.setTimeout(90_000);
	await openEditor(page);
	await openMenu(page);
	await menu(page).getByRole("row", { name: "GIF" }).click();
	await menu(page).getByText("One GIF per chapter").click();
	await menu(page).getByRole("button", { name: "Export 2 GIFs" }).click();
	await expect(card(page).getByText("Export complete")).toBeVisible({ timeout: 60_000 });
	await expect(card(page).getByText("demo GIFs")).toBeVisible();
	const asked = await page.evaluate(() => window.saved.asked);
	expect(asked).toEqual([{ name: "demo GIFs", title: "Choose where to save the GIFs" }]);
	const gifs = await page.evaluate(() =>
		window.saved.gifs.map(({ path, data }) => {
			const bytes = new Uint8Array(data);
			let durationMs = 0;
			// Every frame says before its picture how long it stays.
			for (let at = 0; at + 7 < bytes.length; at++)
				if (bytes[at] === 0x21 && bytes[at + 1] === 0xf9 && bytes[at + 2] === 4)
					durationMs += 10 * (bytes[at + 4] + 256 * bytes[at + 5]);
			return { path, durationMs };
		}),
	);
	expect(gifs.map(({ path }) => path)).toEqual([
		"/home/me/demo GIFs/1 Make a project.gif",
		"/home/me/demo GIFs/2 Look at it.gif",
	]);
	// The chapters take 1 and 0.6 seconds. A frame of a GIF takes up to 0.1.
	expect(Math.abs(gifs[0].durationMs - 1000)).toBeLessThan(150);
	expect(Math.abs(gifs[1].durationMs - 600)).toBeLessThan(150);
});

test("without steps there is no guide, and one chapter is just the video", async ({ page }) => {
	await openEditor(page, null);
	await openMenu(page);
	await menu(page).getByRole("row", { name: "GIF" }).click();
	await expect(menu(page).getByRole("row", { name: "Guide" })).toHaveCount(0);
	await expect(menu(page).getByText("One GIF per chapter")).toHaveCount(0);
});
