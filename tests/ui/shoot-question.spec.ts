import { expect, type Page, test } from "@playwright/test";
import type { ShootAnswer, ShootQuestion, ShootStatus } from "../../src/shared/shootAgain";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

declare global {
	interface Window {
		/** What the window told the main process. */
		shoot: { answers: [number, ShootAnswer][]; heights: number[]; send(status: object): void };
		/** Where the mouse is in the recording. */
		pointer: { cx: number; cy: number } | null;
	}
}

const step = {
	id: "b",
	action: "click",
	label: "New project",
	at: { cx: 0.5, cy: 0.12 },
	box: { x: 0.46, y: 0.105, width: 0.08, height: 0.03 },
} as const;

const playing = (question: Partial<ShootQuestion>): ShootStatus =>
	({
		version: 1,
		phase: "playing",
		asks: "person",
		projectPath: "/demo.showrun",
		name: "demo",
		step: { index: 3, count: 12, step },
		question: {
			id: 7,
			kind: "missing",
			step,
			answers: ["again", "same place", "label", "point", "skip", "stop"],
			...question,
		},
	}) as ShootStatus;

/** Opens the window with a question, as the main process does. */
async function ask(page: Page, status: ShootStatus) {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(
		page,
		(first) => {
			const listeners = new Set<(status: ShootStatus) => void>();
			let now = first;
			window.pointer = null;
			window.shoot = {
				answers: [],
				heights: [],
				send(changed) {
					now = { ...now, ...changed, version: now.version + 1 };
					for (const listener of listeners) listener(now);
				},
			};
			window.electronAPI.shootAgain = {
				status: async () => now,
				onStatus(callback) {
					listeners.add(callback);
					return () => listeners.delete(callback);
				},
				answer: async (id, answer) => {
					window.shoot.answers.push([id, answer]);
					return true;
				},
				pointer: async () => window.pointer,
				setQuestionHeight: (height) => window.shoot.heights.push(height),
			} as never;
		},
		status,
	);
	await page.setViewportSize({ width: 400, height: 520 });
	await page.goto("/?windowType=shoot-again");
	await expect(page.getByRole("alertdialog")).toBeVisible();
}

const answers = (page: Page) => page.evaluate(() => window.shoot.answers);
const click = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();

test("a renamed button is one click away", async ({ page }) => {
	await ask(page, playing({ maybe: "Create project" }));
	await expect(page.getByText("Step 3 of 12: Click “New project”")).toBeVisible();
	await expect(page.getByRole("alertdialog")).toHaveAccessibleName(
		"“New project” isn't on the screen. Is it called “Create project” now?",
	);
	await click(page, "Use “Create project”");
	expect(await answers(page)).toEqual([[7, { do: "label", label: "Create project" }]]);
	// One answer is enough.
	await expect(page.getByRole("button", { name: "Skip step" })).toBeDisabled();
	await page.evaluate(() => window.shoot.send({ question: undefined }));
	await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("another name can be typed", async ({ page }) => {
	await ask(page, playing({}));
	await click(page, "Other name…");
	const field = page.getByRole("textbox", { name: "What does it say now?" });
	await expect(field).toBeFocused();
	await expect(page.getByRole("button", { name: "Use it" })).toBeDisabled();
	await field.press("Escape");
	await click(page, "Other name…");
	await field.fill(" Neues Projekt ");
	await field.press("Enter");
	expect(await answers(page)).toEqual([[7, { do: "label", label: "Neues Projekt" }]]);
});

test("pointing at the button takes where the mouse is after three seconds", async ({ page }) => {
	await page.clock.install();
	await ask(page, playing({}));
	await click(page, "Point at it");
	await expect(page.getByRole("timer")).toHaveText("3");
	for (const seconds of ["2", "1"]) {
		await page.clock.runFor(1000);
		await expect(page.getByRole("timer")).toHaveText(seconds);
	}
	await page.clock.runFor(1000);
	await expect(page.getByRole("status")).toHaveText("That is outside the recorded part.");
	expect(await answers(page)).toEqual([]);

	await click(page, "Point at it");
	await page.evaluate(() => {
		window.pointer = { cx: 0.25, cy: 0.5 };
	});
	for (let second = 0; second < 3; second++) await page.clock.runFor(1000);
	await expect
		.poll(() => answers(page))
		.toEqual([[7, { do: "point", at: { cx: 0.25, cy: 0.5 } }]]);
});

test("the last take shows the button, and the window grows with it", async ({ page }) => {
	await ask(page, playing({}));
	const before = await page.evaluate(() => window.shoot.heights.at(-1) ?? 0);
	await page.evaluate((from) => {
		const canvas = Object.assign(document.createElement("canvas"), {
			width: 1440,
			height: 900,
		});
		const context = canvas.getContext("2d");
		if (!context) return;
		context.fillStyle = "#f4f4f5";
		context.fillRect(0, 0, 1440, 900);
		context.fillStyle = "#2563eb";
		context.fillRect(645, 86, 150, 44);
		context.fillStyle = "#fff";
		context.font = "500 17px sans-serif";
		context.textAlign = "center";
		context.fillText("New project", 720, 114);
		const picture = { url: canvas.toDataURL("image/jpeg"), at: { cx: 0.5, cy: 0.12 } };
		window.shoot.send({ question: { ...from, picture } });
	}, playing({}).question);
	await expect(page.getByRole("img", { name: "Click “New project”" })).toBeVisible();
	await expect
		.poll(() => page.evaluate(() => window.shoot.heights.at(-1) ?? 0))
		.toBeGreaterThan(before + 150);
	await page.screenshot({ path: test.info().outputPath("missing.png") });
});

test("every problem has its own words", async ({ page }) => {
	await ask(
		page,
		playing({ kind: "mouse", answers: ["again", "stop"] } as Partial<ShootQuestion>),
	);
	await expect(page.getByText("The mouse was moved.")).toBeVisible();
	await click(page, "Go on");
	await page.evaluate(
		(question) => window.shoot.send({ question }),
		playing({ id: 8, kind: "outside", answers: ["skip", "point", "stop"] }).question,
	);
	await click(page, "I did it, go on");
	await page.evaluate(
		(question) => window.shoot.send({ question, step: undefined }),
		playing({ id: 9, kind: "start" }).question,
	);
	await expect(page.getByText("Before the recording starts")).toBeVisible();
	await click(page, "Start anyway");
	await page.evaluate(
		(question) => window.shoot.send({ question }),
		playing({
			id: 10,
			kind: "failed",
			message: "xdotool isn't installed.",
		} as Partial<ShootQuestion>).question,
	);
	await expect(page.getByText("xdotool isn't installed.")).toBeVisible();
	await click(page, "Stop");
	expect(await answers(page)).toEqual([
		[7, { do: "again" }],
		[8, { do: "skip" }],
		[9, { do: "same place" }],
		[10, { do: "stop" }],
	]);
});
