import { expect, type Page, test } from "@playwright/test";
import type { AgentStepsFile } from "../../src/shared/agentSteps";
import type { DesktopControlStatus } from "../../src/shared/desktopControl";
import type { ShootPlan, ShootRequest, ShootStatus } from "../../src/shared/shootAgain";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

type Request = Omit<ShootRequest, "projectPath">;
declare global {
	interface Window {
		/** The main process of this test. */
		take: {
			plan: ShootPlan;
			control: DesktopControlStatus;
			started: Request[];
			stops: number;
			seen: number[];
			opened: string[];
			send(status: Partial<ShootStatus>): void;
		};
	}
}

const steps: AgentStepsFile = {
	version: 2,
	target: { kind: "window", title: "Taskbook" },
	steps: [
		{ id: "a", action: "click", label: "New project", startMs: 500, endMs: 900 },
		{ id: "b", action: "type", secret: true, startMs: 1000, endMs: 1500 },
	],
};
const sources = {
	screens: [{ name: "DP-1", focused: true }],
	windows: [
		{ address: "0x1", title: "Taskbook", app: "taskbook" },
		{ address: "0x2", title: "Notes", app: "notes" },
	],
	match: { window: "0x1" },
};
const plan: ShootPlan = {
	projectPath: "/projects/demo.showrun",
	name: "demo",
	count: 2,
	privateTexts: [],
	target: { kind: "window", title: "Taskbook" },
	sources,
};
const control: DesktopControlStatus = {
	supported: true,
	desktop: "x11",
	enabled: true,
	running: true,
	forced: false,
	missing: [],
};

/** Opens the editor with a saved project whose take has steps. */
async function openEditor(
	page: Page,
	setup: { plan?: Partial<ShootPlan>; control?: Partial<DesktopControlStatus> } = {},
	file: AgentStepsFile | null = steps,
) {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(
		page,
		({ plan, control, file }) => {
			const listeners = new Set<(status: ShootStatus) => void>();
			let now: ShootStatus | null = null;
			const project = (name: string) => ({
				version: 2,
				projectId: name,
				videoPath: `${location.origin}/tests/ui/fixtures/preview.mp4`,
				editor: {},
			});
			window.take = {
				plan,
				control,
				started: [],
				stops: 0,
				seen: [],
				opened: [],
				send(status) {
					now = {
						asks: "person",
						projectPath: plan.projectPath,
						name: plan.name,
						phase: "reading",
						...status,
						version: (now?.version ?? 0) + 1,
					};
					for (const listener of listeners) listener(now);
				},
			};
			Object.assign(window.electronAPI, {
				loadCurrentProjectFile: async () => ({
					success: true,
					path: plan.projectPath,
					project: project("demo"),
				}),
				openProjectFileAtPath: async (path: string) => {
					window.take.opened.push(path);
					return { success: true, path, project: project("again") };
				},
				desktopControl: async (enabled?: boolean) => {
					if (enabled) {
						Object.assign(window.take.control, { enabled, running: true });
						Object.assign(window.take.plan, {
							sources: { screens: [{ name: "DP-1", focused: true }], windows: [] },
						});
					}
					return { ...window.take.control };
				},
				takeSteps: { load: async () => file },
				shootAgain: {
					describe: async () => structuredClone(window.take.plan),
					start: async (request: Request) => {
						window.take.started.push(request);
						window.take.send({ progress: 0 });
						return now;
					},
					stop: async () => {
						window.take.stops++;
						window.take.send({ phase: "stopped" });
					},
					seen: async (version: number) => {
						window.take.seen.push(version);
					},
					status: async () => now,
					onStatus: (listener: (status: ShootStatus) => void) => {
						listeners.add(listener);
						return () => listeners.delete(listener);
					},
				},
			});
		},
		{ plan: { ...plan, ...setup.plan }, control: { ...control, ...setup.control }, file },
	);
	await page.goto("/?windowType=editor");
	await expect(page.getByRole("button", { name: "Rename project" })).toHaveText("demo", {
		timeout: 20_000,
	});
}

const button = (page: Page) => page.getByRole("button", { name: "Shoot again", exact: true });
async function openDialog(page: Page) {
	await button(page).click();
	const dialog = page.getByRole("dialog", { name: "Shoot again" });
	await expect(dialog).toBeVisible();
	return dialog;
}
const started = (page: Page) => page.evaluate(() => window.take.started);

test("only a take with steps can be shot again", async ({ page }) => {
	await openEditor(page, {}, null);
	await expect(button(page)).toHaveCount(0);
});

test("the last take's window is chosen already", async ({ page }) => {
	await openEditor(page);
	const dialog = await openDialog(page);
	await expect(dialog.getByRole("button", { name: /What to record/ })).toContainText("Taskbook");
	await dialog.getByRole("switch", { name: "My app is in another language now" }).press("Space");
	await dialog.getByRole("button", { name: "Shoot again" }).click();
	expect(await started(page)).toEqual([{ texts: {}, newLabels: true }]);
	await expect(dialog.getByRole("progressbar", { name: "Reading the last take…" })).toBeVisible();
	// The recording bar takes over.
	await page.evaluate(() => window.take.send({ phase: "starting" }));
	await expect(dialog).toBeHidden();
	expect(await page.evaluate(() => window.take.stops)).toBe(0);
});

test("a window that isn't open is waited for, or replaced", async ({ page }) => {
	await openEditor(page, { plan: { sources: { ...sources, match: undefined } } });
	const dialog = await openDialog(page);
	const start = dialog.getByRole("button", { name: "Shoot again" });
	await expect(dialog.getByRole("status")).toHaveText(
		"“Taskbook” isn't open. Open it, or choose something else.",
	);
	await expect(start).toBeDisabled();
	await page.evaluate(() => {
		if (window.take.plan.sources) window.take.plan.sources.match = { window: "0x1" };
	});
	await expect(start).toBeEnabled();
	await expect(dialog.getByRole("status")).toHaveCount(0);

	await dialog.getByRole("button", { name: /What to record/ }).click();
	await expect(page.getByRole("option")).toHaveText(["Taskbook", "Notes", "Screen DP-1"]);
	await page.getByRole("option", { name: "Screen DP-1" }).click();
	await start.click();
	expect(await started(page)).toEqual([{ texts: {}, record: { screen: "DP-1" } }]);
});

test("the mouse and keyboard are asked for first", async ({ page }) => {
	await openEditor(page, {
		plan: { sources: undefined, target: undefined },
		control: { enabled: false, running: false },
	});
	const dialog = await openDialog(page);
	await expect(dialog.getByRole("button", { name: "Shoot again" })).toBeDisabled();
	await expect(dialog.getByRole("button", { name: /What to record/ })).toHaveCount(0);
	await dialog
		.getByRole("switch", { name: "Let Showrun use the mouse and keyboard" })
		.press("Space");
	await dialog.getByRole("button", { name: /What to record/ }).click();
	await page.getByRole("option", { name: "Screen DP-1" }).click();
	await expect(dialog.getByRole("button", { name: "Shoot again" })).toBeEnabled();
});

test("control that is allowed but didn't start says why", async ({ page }) => {
	const error = "Port 47615 is already in use. Is another copy running?";
	await openEditor(page, {
		plan: { sources: undefined },
		control: { running: false, error },
	});
	const dialog = await openDialog(page);
	await expect(dialog.getByRole("alert")).toHaveText(error);
	await expect(dialog.getByRole("button", { name: "Shoot again" })).toBeDisabled();
});

test("a missing program is named, and looked for again", async ({ page }) => {
	await openEditor(page, { control: { missing: ["xdotool"] } });
	const dialog = await openDialog(page);
	const hint = dialog.getByText("Install this first: xdotool");
	await expect(hint).toBeVisible();
	await expect(dialog.getByRole("button", { name: "Shoot again" })).toBeDisabled();
	await page.evaluate(() => {
		window.take.control.missing = [];
		window.dispatchEvent(new Event("focus"));
	});
	await expect(hint).toHaveCount(0);
	await expect(dialog.getByRole("button", { name: "Shoot again" })).toBeEnabled();
});

test("private text is asked for and sent along", async ({ page }) => {
	await openEditor(page, {
		plan: {
			privateTexts: [
				{ id: "b", index: 2, field: "Password" },
				{ id: "c", index: 4 },
			],
		},
	});
	const dialog = await openDialog(page);
	const password = dialog.getByLabel("Password");
	await expect(password).toHaveAttribute("type", "password");
	await expect(dialog.getByLabel("Step 4")).toBeVisible();
	await password.fill("hunter2");
	await dialog.getByRole("button", { name: "Shoot again" }).click();
	expect(await started(page)).toEqual([{ texts: { b: "hunter2" } }]);
});

test("reading can be cancelled", async ({ page }) => {
	await openEditor(page);
	const dialog = await openDialog(page);
	await dialog.getByRole("button", { name: "Shoot again" }).click();
	await dialog.getByRole("button", { name: "Cancel" }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByText("Stopped. Your project is as it was.")).toBeVisible();
	expect(await page.evaluate(() => window.take.seen.length)).toBe(1);
});

test("what went wrong is said in full", async ({ page }) => {
	await openEditor(page);
	const dialog = await openDialog(page);
	await dialog.getByRole("button", { name: "Shoot again" }).click();
	await page.evaluate(() =>
		window.take.send({ phase: "failed", message: "The window was closed." }),
	);
	await expect(dialog).toBeHidden();
	await expect(page.getByText("The demo couldn't be shot again")).toBeVisible();
	await expect(page.getByText("The window was closed.")).toBeVisible();
	// It can be tried again.
	await openDialog(page);
	await expect(dialog.getByRole("button", { name: "Shoot again" })).toBeEnabled();
});

const web = {
	target: { kind: "web", url: "https://example.com/app" },
	sources: undefined,
} satisfies Partial<ShootPlan>;
const finished = (page: Page) =>
	page.evaluate(() =>
		window.take.send({
			phase: "done",
			inBrowser: true,
			result: {
				projectPath: "/projects/demo (take 2).showrun",
				report: {
					notes: [
						{ about: "blurs", text: "Check the blur.", check: true },
						{ about: "zooms", text: "2 zooms moved." },
					],
					lengthMs: { before: 5000, after: 6000 },
				},
			},
		}),
	);

test("a web page is recorded behind the dialog, and opens when it is ready", async ({ page }) => {
	await openEditor(page, { plan: web, control: { enabled: false, running: false } });
	const dialog = await openDialog(page);
	await expect(dialog.getByText("https://example.com/app")).toBeVisible();
	await expect(dialog.getByRole("switch")).toHaveCount(0);
	await dialog.getByRole("button", { name: "Shoot again" }).click();
	await page.evaluate(() => window.take.send({ phase: "playing", inBrowser: true }));
	await expect(dialog.getByRole("progressbar", { name: "Recording the steps…" })).toBeVisible();
	await finished(page);
	await expect(dialog).toBeHidden();
	await expect(page.getByText("“demo (take 2)” is ready")).toBeVisible({ timeout: 20_000 });
	await expect(page.getByText("Things to check: 1")).toBeVisible();
	expect(await page.evaluate(() => window.take.opened)).toEqual([
		"/projects/demo (take 2).showrun",
	]);
	await page.getByRole("button", { name: "Show", exact: true }).click();
	await expect(page.getByRole("region", { name: "Steps" })).toBeVisible();
});

test("whoever goes on working opens the new take themselves", async ({ page }) => {
	await openEditor(page, { plan: web });
	const dialog = await openDialog(page);
	await dialog.getByRole("button", { name: "Shoot again" }).click();
	await page.evaluate(() => window.take.send({ phase: "playing", inBrowser: true }));
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
	// It is still there behind the button.
	await openDialog(page);
	await expect(dialog.getByRole("progressbar")).toBeVisible();
	await page.keyboard.press("Escape");
	await finished(page);
	const open = page.getByRole("button", { name: "Open", exact: true });
	await expect(open).toBeVisible();
	expect(await page.evaluate(() => [window.take.opened, window.take.stops])).toEqual([[], 0]);
	await open.click();
	await expect
		.poll(() => page.evaluate(() => window.take.opened))
		.toEqual(["/projects/demo (take 2).showrun"]);
});
