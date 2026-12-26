import { expect, type Locator, type Page, test } from "@playwright/test";
import type {
	AgentStep,
	AgentStepsFile,
	PlannedStep,
	StepTarget,
} from "../../src/shared/agentSteps";
import type { SavedDemoScript } from "../../src/shared/demoScript";
import type { TakeStepsChange } from "../../src/shared/takeSteps";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

declare global {
	interface Window {
		/** The steps file of this test, and what was asked about it. */
		stepsFile: {
			saved: AgentStepsFile | null;
			changes: TakeStepsChange[];
			reads: number;
			pictures: number[];
			pointed: { ms: number; at: { cx: number; cy: number } }[];
			shot: number;
			/** Lets the reading of labels end. */
			finishReading(): void;
			/** Ends saving a script, with a problem if it is a text. */
			endSaving?(saved: SavedDemoScript | null | string): void;
		};
	}
}

const click = (id: string, label: string, startMs: number, more: Partial<AgentStep> = {}) => ({
	id,
	action: "click" as const,
	button: "left" as const,
	count: 1,
	label,
	at: { cx: 0.5, cy: 0.5 },
	box: { x: 0.45, y: 0.47, width: 0.1, height: 0.06 },
	startMs,
	endMs: startMs + 100,
	...more,
});
const take: AgentStepsFile = {
	version: 2,
	target: { kind: "window", title: "Taskbook" },
	labelsRead: true,
	steps: [
		{ id: "intro", action: "chapter", note: "Make a project", startMs: 0, endMs: 0 },
		click("open", "New project", 1200),
		{ id: "name", action: "type", text: "Website", startMs: 2500, endMs: 3000 },
		click("create", "Create", 4100),
	],
};

type Setup = {
	file?: AgentStepsFile | null;
	/** What is written where someone points. */
	label?: StepTarget;
	/** The labels aren't known yet. */
	unread?: boolean;
	editor?: object;
	/** When the picture stood still. */
	still?: { startMs: number; endMs: number }[];
};

/** Opens the editor with a saved project whose recording has these steps. */
async function openEditor(page: Page, setup: Setup = {}) {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(
		page,
		({ file, label, editor, still }) => {
			// The change is made by the code that the main process uses.
			const code = "/src/shared/takeSteps.ts";
			const draw = () => {
				const canvas = document.createElement("canvas");
				[canvas.width, canvas.height] = [960, 600];
				const context = canvas.getContext("2d");
				if (context) {
					context.fillStyle = "#e5e7eb";
					context.fillRect(0, 0, 960, 600);
					context.fillStyle = "#111827";
					context.font = "24px sans-serif";
					context.fillText("New project", 410, 308);
				}
				return canvas.toDataURL();
			};
			const reading = Promise.withResolvers<void>();
			window.stepsFile = {
				saved: file,
				changes: [],
				reads: 0,
				pictures: [],
				pointed: [],
				shot: 0,
				finishReading: () => reading.resolve(),
			};
			const project = {
				version: 2,
				projectId: "demo",
				videoPath: `${location.origin}/tests/ui/fixtures/preview.mp4`,
				editor,
			};
			Object.assign(window.electronAPI, {
				loadCurrentProjectFile: async () => ({
					success: true,
					path: "/projects/demo.showrun",
					project,
				}),
				takeSteps: {
					load: async () => structuredClone(window.stepsFile.saved),
					read: async () => {
						window.stepsFile.reads++;
						await reading.promise;
						const { saved } = window.stepsFile;
						if (!saved) return null;
						saved.labelsRead = true;
						for (const step of saved.steps)
							if (step.action === "click") step.label ??= "Import";
						return structuredClone(saved);
					},
					still: async () => still,
					change: async (_video: string, change: object) => {
						const { applyStepsChange } = await import(/* @vite-ignore */ code);
						window.stepsFile.changes.push(change);
						window.stepsFile.saved = applyStepsChange(window.stepsFile.saved, change);
						return structuredClone(window.stepsFile.saved);
					},
					picture: async (_video: string, ms: number) => {
						window.stepsFile.pictures.push(ms);
						return draw();
					},
					label: async (_video: string, ms: number, at: { cx: number; cy: number }) => {
						window.stepsFile.pointed.push({ ms, at });
						return label;
					},
				},
				shootAgain: {
					describe: async () => {
						window.stepsFile.shot++;
						throw new Error("Not in this test.");
					},
					status: async () => null,
					onStatus: () => () => undefined,
					saveScript: () =>
						new Promise((resolve, reject) => {
							window.stepsFile.endSaving = (saved) =>
								typeof saved === "string"
									? reject(new Error(saved))
									: resolve(saved);
						}),
				},
			});
		},
		{
			file: setup.file === undefined ? take : setup.file,
			label: setup.label ?? {},
			editor: setup.editor ?? {},
			still: setup.still ?? [],
		},
	);
	await page.goto("/?windowType=editor");
	await expect(page.getByRole("button", { name: "Rename project" })).toHaveText("demo", {
		timeout: 20_000,
	});
}

const section = (page: Page) => page.getByRole("radio", { name: "Steps" });
async function openSteps(page: Page, setup?: Setup) {
	await openEditor(page, setup);
	await section(page).click();
	const panel = page.getByRole("region", { name: "Steps" });
	await expect(panel).toBeVisible();
	return panel;
}
const step = (panel: Locator, name: string | RegExp) =>
	panel.getByRole("listitem").filter({ has: panel.page().getByRole("button", { name }) });
/** What the list says, one line for each step. */
const lines = (panel: Locator) =>
	panel
		.locator("[data-step]")
		.evaluateAll((buttons) =>
			buttons.map((button) => (button as HTMLElement).innerText.replace(/\n+/g, " | ")),
		);
const saved = (page: Page) => page.evaluate(() => window.stepsFile.saved as AgentStepsFile);
const videoMs = (page: Page) =>
	page.evaluate(() => Math.round((document.querySelector("video")?.currentTime ?? 0) * 1000));

test("lists what was done, and goes there", async ({ page }) => {
	const panel = await openSteps(page);
	await expect(panel.locator("[data-step]")).toHaveCount(4);
	expect(await lines(panel)).toEqual([
		"Make a project | 0:00",
		"Click “New project” | 0:01",
		"Type “Website” | 0:02",
		"Click “Create” | 0:04",
	]);
	const create = step(panel, /^Click “Create”/);
	const button = create.getByRole("button", { name: /^Click “Create”/ });
	await expect(button).toHaveAttribute("aria-expanded", "false");
	await button.click();
	await expect(button).toHaveAttribute("aria-expanded", "true");
	await expect(button).toHaveAttribute("aria-current", "step");
	await expect.poll(() => videoMs(page)).toBe(4100);
	// It shows what the step was on, from right before the click.
	await expect(create.getByRole("img", { name: "Click “Create”" })).toBeVisible();
	expect(await page.evaluate(() => window.stepsFile.pictures)).toEqual([4080]);
	await expect(create.getByLabel("Text on it")).toHaveValue("Create");
	await button.click();
	await expect(button).toHaveAttribute("aria-expanded", "false");
});

test("changes the next take and leaves this one", async ({ page }) => {
	const panel = await openSteps(page);
	await expect(panel.getByText("This video stays as it is")).toHaveCount(0);
	await step(panel, /^Type/).getByRole("button", { name: /^Type/ }).click();
	const text = panel.getByLabel("Text", { exact: true });
	await text.fill("Shop");
	await text.press("Enter");
	await expect(step(panel, /^Type “Shop”/)).toContainText("Changed");
	await expect(panel.getByText("This video stays as it is")).toBeVisible();
	await expect
		.poll(async () => (await saved(page)).next?.map(({ id, text }) => text ?? id))
		.toEqual(["intro", "open", "Shop", "create"]);
	expect((await saved(page)).steps[2].text).toBe("Website");

	// Escape leaves a field as it was.
	await text.fill("Nothing");
	await text.press("Escape");
	await expect(text).toHaveValue("Shop");
	await expect.poll(async () => (await saved(page)).next?.[2].text).toBe("Shop");

	await panel.getByRole("button", { name: "Undo all changes" }).click();
	await expect(step(panel, /^Type “Website”/)).not.toContainText("Changed");
	await expect.poll(async () => (await saved(page)).next).toBeUndefined();
	await page.getByRole("button", { name: "Bring changes back" }).click();
	await expect(step(panel, /^Type “Shop”/)).toContainText("Changed");
});

test("writes notes for this take and the next one", async ({ page }) => {
	const panel = await openSteps(page);
	await step(panel, /^Click “New project”/)
		.getByRole("button", { name: /^Click/ })
		.click();
	const note = panel.getByLabel("Note");
	await note.fill("Start here");
	await note.blur();
	await expect.poll(async () => (await saved(page)).steps[1].note).toBe("Start here");
	expect((await saved(page)).next).toBeUndefined();
	await panel.getByRole("button", { name: /^Make a project/i }).click();
	const title = panel.getByLabel("Title");
	await title.fill("A new project");
	await title.press("Enter");
	await expect.poll(async () => (await saved(page)).steps[0].note).toBe("A new project");
	await expect(panel.getByText("This video stays as it is")).toHaveCount(0);
});

test("adds a step after the open one", async ({ page }) => {
	const panel = await openSteps(page);
	await step(panel, /^Type/).getByRole("button", { name: /^Type/ }).click();
	await panel.getByRole("button", { name: "Add a step" }).click();
	await expect(page.getByText("After: Type “Website”")).toBeVisible();
	await page.getByRole("menuitem", { name: "Press keys" }).click();
	// It opens and waits for the shortcut.
	const added = step(panel, /^Press keys/);
	await expect(added).toContainText("Needs keys");
	const keys = panel.getByLabel("Keys", { exact: true });
	await expect(keys).toBeFocused();
	await keys.press("Control+Shift+n");
	await expect(keys).toHaveValue("ctrl+shift+n");
	await expect(step(panel, /^Press Ctrl\+Shift\+N/)).toContainText("New");
	await keys.fill("nokey");
	await keys.press("Enter");
	await expect(panel.getByText("Showrun doesn't know this key.")).toBeVisible();
	// In an empty field, keys like Enter count too.
	await keys.fill("");
	await keys.press("Enter");
	await expect(keys).toHaveValue("enter");
	await expect(step(panel, /^Press Enter/)).toContainText("New");
});

test("moves, takes out and puts back steps", async ({ page }) => {
	const next: PlannedStep[] = take.steps.map(({ startMs, endMs, ...step }) => step);
	next.splice(3, 0, { id: "enter", action: "keys", keys: "enter" });
	const panel = await openSteps(page, { file: { ...take, next } });
	const enterButton = panel.getByRole("button", { name: /^Press Enter/ });
	await enterButton.focus();
	await enterButton.press("Alt+ArrowDown");
	await expect
		.poll(async () => (await lines(panel)).map((line) => line.split(" ")[0]))
		.toEqual(["Make", "Click", "Type", "Click", "Press"]);
	await expect(enterButton).toBeFocused();
	await enterButton.press("ArrowUp");
	const createButton = panel.getByRole("button", { name: /^Click “Create”/ });
	await expect(createButton).toBeFocused();
	await createButton.press("Delete");
	await expect(
		step(panel, /^Click “Create”/).getByRole("button", { name: "Put back" }),
	).toBeVisible();
	await expect(createButton).toBeFocused();
	await expect
		.poll(async () => (await saved(page)).next?.map(({ action }) => action))
		.toEqual(["chapter", "click", "type", "keys"]);
	await panel.getByRole("button", { name: "Put back" }).click();
	await expect(panel.getByRole("button", { name: "Put back" })).toHaveCount(0);
	await step(panel, /^Press Enter/).hover();
	await panel.getByRole("button", { name: "Options for Press Enter" }).click();
	await page.getByRole("menuitem", { name: "Remove" }).click();
	await expect(panel.locator("[data-step]")).toHaveCount(4);
	await expect.poll(async () => (await saved(page)).next).toBeUndefined();
});

test("takes a place from the picture", async ({ page }) => {
	const target: StepTarget = {
		label: "Import",
		box: { x: 0.2, y: 0.2, width: 0.1, height: 0.05 },
	};
	const panel = await openSteps(page, { label: target });
	await panel.getByRole("button", { name: "Add a step" }).click();
	await expect(page.getByText("After: Make a project")).toBeVisible();
	await page.getByRole("menuitem", { name: "Click", exact: true }).click();
	const added = step(panel, "Click Needs a place");
	await expect(added).toBeVisible();
	await added.getByRole("button", { name: "Choose in the picture" }).click();
	const dialog = page.getByRole("dialog", { name: "What is this step on?" });
	await expect(dialog.getByRole("button", { name: "Use this place" })).toBeDisabled();
	const picture = dialog.getByRole("button", { name: "Click on it in the picture." });
	const area = await picture.boundingBox();
	if (!area) throw new Error("There is no picture.");
	await picture.click({ position: { x: area.width / 4, y: area.height / 4 } });
	await expect(dialog.getByRole("status")).toHaveText("It says “Import”.");
	await dialog.getByRole("button", { name: "Use this place" }).click();
	await expect(dialog).toHaveCount(0);
	await expect(step(panel, /^Click “Import”/)).toContainText("New");
	const find = async () => (await saved(page)).next?.find(({ label }) => label === "Import");
	await expect.poll(find).toMatchObject({ action: "click", ...target });
	const chosen = await find();
	expect(chosen?.at?.cx).toBeCloseTo(0.25, 1);
	expect(chosen?.at?.cy).toBeCloseTo(0.25, 1);
	expect(chosen?.seenMs).toBe((await page.evaluate(() => window.stepsFile.pointed))[0].ms);
});

test("asks for what is missing before it shoots again", async ({ page }) => {
	const panel = await openSteps(page);
	await panel.getByRole("button", { name: "Add a step" }).click();
	await page.getByRole("menuitem", { name: "Bring a window to the front" }).click();
	await expect(panel.getByLabel("Window title")).toBeFocused();
	await expect(panel.getByRole("button", { name: "Finish the steps" })).toBeVisible();
	await page.getByRole("radio", { name: "Scene" }).click();
	await page.getByRole("banner").getByRole("button", { name: "Shoot again" }).click();
	// The list opens instead.
	await expect(page.getByText("Some steps still need something first")).toBeVisible();
	await panel.getByRole("button", { name: "Finish the steps" }).click();
	const title = panel.getByLabel("Window title");
	await expect(title).toBeFocused();
	await title.fill("Notes");
	await title.press("Enter");
	await expect(step(panel, /^Bring “Notes” to the front/)).toContainText("New");
	await panel.getByRole("button", { name: "Shoot again" }).click();
	await expect(page.getByRole("dialog", { name: "Shoot again" })).toBeVisible();
});

test("ticks off what there is to check in a new take", async ({ page }) => {
	const panel = await openSteps(page, {
		file: {
			...take,
			reshot: {
				from: "/projects/demo.showrun",
				lengthMs: { before: 12_400, after: 13_000 },
				notes: [
					{
						about: "blur",
						key: "blurBoth",
						text: "Check that this blur covers what it should.",
						check: true,
						atMs: 4100,
					},
					{ about: "steps", key: "stepsAll", vars: { count: 3 }, text: "All 3 steps." },
				],
			},
		},
	});
	const card = panel.getByRole("region", { name: "Check this take" });
	await expect(card).toContainText("It is 0:13 long. The one before was 0:12.");
	await expect(card.getByText("All 3 steps are there again.")).not.toBeVisible();
	await card.getByRole("button", { name: "What changed" }).click();
	await expect(card.getByText("All 3 steps are there again.")).toBeVisible();
	await card.getByRole("button", { name: "Show it at 0:04" }).click();
	await expect.poll(() => videoMs(page)).toBe(4100);
	const blur = panel.getByText(/^Check that this blur covers/);
	await blur.click();
	await expect(panel.getByRole("region", { name: "This take is checked" })).toBeVisible();
	await expect.poll(async () => (await saved(page)).reshot?.notes[0].check).toBeUndefined();
	await blur.click();
	await expect(card).toBeVisible();
	await expect.poll(async () => (await saved(page)).reshot?.notes[0].check).toBe(true);
});

/** The last row of what the steps can do for the video. */
/** What every demo can become. */
const always = ["Written guideCreate…", "Demo scriptSave…"];

test("makes captions of notes, and they follow the notes", async ({ page }) => {
	const panel = await openSteps(page, {
		file: {
			...take,
			steps: take.steps.map((each) =>
				each.id === "open" ? { ...each, note: "Every project starts here." } : each,
			),
		},
	});
	const captions = page.locator('[data-variant="caption"]');
	const offer = panel.getByRole("list", { name: "This video" });
	await expect(offer.getByRole("listitem")).toHaveText(["1 noteShow as captions", ...always]);
	await offer.getByRole("button", { name: "Show as captions" }).click();
	await expect(captions).toHaveCount(1);
	await expect(captions).toContainText("Every project starts here.");
	await expect(captions).toHaveAttribute("data-start-ms", "1200");
	await expect(offer.getByRole("listitem")).toHaveText(always);

	await step(panel, /^Click “New project”/)
		.getByRole("button", { name: /^Click/ })
		.click();
	const note = panel.getByLabel("Note");
	await note.fill("Start here.");
	await note.blur();
	await expect(captions).toContainText("Start here.");
	await step(panel, /^Click “Create”/)
		.getByRole("button", { name: /^Click/ })
		.click();
	await note.last().fill("And that is all.");
	await note.last().blur();
	await expect(captions).toHaveCount(2);

	// The message still offers to take it back.
	await page.getByRole("button", { name: "Undo", exact: true }).last().click();
	await expect(captions).toHaveCount(0);
	await expect(offer.getByRole("listitem")).toHaveText(["2 notesShow as captions", ...always]);
});

test("gives the chapters with their times, and cuts out waiting time", async ({ page }) => {
	const panel = await openSteps(page, {
		file: {
			...take,
			steps: [
				take.steps[0],
				click("open", "New project", 600),
				{ id: "end", action: "chapter", note: "Look at it", startMs: 3700, endMs: 3700 },
				take.steps[3],
			],
		},
		still: [{ startMs: 800, endMs: 3800 }],
	});
	const offer = panel.getByRole("list", { name: "This video" });
	await expect(offer.getByRole("listitem")).toHaveCount(4);
	await page.evaluate(() => {
		Object.assign(window.electronAPI, {
			writeClipboardText: async (text: string) => {
				document.documentElement.dataset.copied = text;
				return { success: true };
			},
		});
	});
	const copied = page.locator("html");
	await offer.getByRole("button", { name: "Copy list" }).click();
	await expect(copied).toHaveAttribute("data-copied", "0:00 Make a project\n0:03 Look at it");
	await offer.getByRole("button", { name: "Cut out" }).click();
	await expect(offer.getByRole("listitem")).toHaveText(["2 chaptersCopy list", ...always]);
	await offer.getByRole("button", { name: "Copy list" }).click();
	await expect(copied).toHaveAttribute("data-copied", "0:00 Make a project\n0:01 Look at it");
});

test("saves the demo as a script", async ({ page }) => {
	const panel = await openSteps(page);
	const save = panel.getByRole("button", { name: "Save…" });
	const saving = panel.getByRole("button", { name: "Saving…" });
	const end = (saved: SavedDemoScript | null | string) =>
		page.evaluate((saved) => window.stepsFile.endSaving?.(saved), saved);
	await page.evaluate(() => {
		Object.assign(window.electronAPI, {
			revealInFolder: async (path: string) => {
				document.documentElement.dataset.shown = path;
				return { success: true };
			},
		});
	});
	await expect(save).toHaveAccessibleDescription("Demo script");
	await save.click();
	await expect(saving).toBeDisabled();
	await end(null);
	await expect(save).toBeEnabled();

	await save.click();
	await expect(saving).toBeVisible();
	const saved = {
		path: "/code/app/demo.yaml",
		command: "showrun shoot demo.yaml",
		variables: [],
		isTargetUnknown: false,
	};
	await end(saved);
	await expect(page.getByText("Saved demo.yaml")).toBeVisible();
	await expect(page.getByText("Shoot it again with: showrun shoot demo.yaml")).toBeVisible();
	await page.getByRole("button", { name: "Show in folder" }).click();
	await expect(page.locator("html")).toHaveAttribute("data-shown", saved.path);

	await save.click();
	await expect(saving).toBeVisible();
	await end("demo.showrun is in that folder already.");
	await expect(page.getByText("The script couldn't be saved")).toBeVisible();
	await expect(page.getByText("demo.showrun is in that folder already.")).toBeVisible();

	// Nobody could shoot one with a step that isn't finished.
	await panel.getByRole("button", { name: "Add a step" }).click();
	await page.getByRole("menuitem", { name: "Bring a window to the front" }).click();
	await save.click();
	await expect(page.getByText("Some steps still need something first")).toBeVisible();
	await expect(saving).toBeHidden();
});

test("reads what was clicked before anything can change", async ({ page }) => {
	const panel = await openSteps(page, {
		file: {
			...take,
			target: undefined,
			labelsRead: undefined,
			clicksOnly: true,
			steps: [click("only", "", 300, { label: undefined, box: undefined })],
		},
	});
	await expect(panel.getByText("Reading what you clicked…")).toBeVisible();
	await expect(panel.getByText("Showrun saves your clicks, not what you typed.")).toBeVisible();
	await expect(panel.getByRole("button", { name: "Add a step" })).toBeDisabled();
	await panel.getByRole("button", { name: /^Click/ }).click();
	await expect(panel.getByLabel("Text on it")).toBeDisabled();
	await page.evaluate(() => window.stepsFile.finishReading());
	await expect(step(panel, /^Click “Import”/)).toBeVisible();
	await expect(panel.getByText("Reading what you clicked…")).toHaveCount(0);
	await expect(panel.getByLabel("Text on it")).toBeEnabled();
	expect(await page.evaluate(() => window.stepsFile.reads)).toBe(1);
});

test("stays away when a recording has no steps", async ({ page }) => {
	await openEditor(page, { file: null });
	await expect(page.getByRole("radio", { name: "Captions" })).toBeVisible();
	await expect(section(page)).toHaveCount(0);
});
