import { expect, type Page, test } from "@playwright/test";
import type { AgentStep, AgentStepsFile } from "../../src/shared/agentSteps";
import type { EditorListener, EditorRequest } from "../../src/shared/editorAgent";
import type { GuideFiles } from "../../src/shared/exportFolder";
import type { TakeStepsChange } from "../../src/shared/takeSteps";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

declare global {
	interface Window {
		/** What an agent talks to. */
		editorAgent: EditorListener;
		written: { guides: { folder: string; files: GuideFiles }[]; gifs: string[] };
	}
}

/** What the agent did. The second click comes after a wait. */
const steps = (secondMs: number): AgentStep[] => [
	{ id: "one", action: "chapter", note: "Make a project", startMs: 0, endMs: 0 },
	{
		id: "open",
		action: "click",
		label: "New project",
		note: "Every project begins here",
		at: { cx: 0.5, cy: 0.5 },
		box: { x: 0.4, y: 0.45, width: 0.2, height: 0.1 },
		startMs: 200,
		pressMs: 300,
		endMs: 350,
	},
	{
		id: "look",
		action: "click",
		label: "Website",
		startMs: secondMs - 100,
		pressMs: secondMs,
		endMs: secondMs + 100,
	},
];
const SHORT = { video: "preview.mp4", endMs: 1600, secondMs: 1400 };
const LONG = { video: "filmstrip.mp4", endMs: 6000, secondMs: 5000 };

async function openEditor(page: Page, take = SHORT) {
	await installDesktopBridge(page, take.video);
	await installDesktopBridgeOverrides(
		page,
		({ file, take }) => {
			window.written = { guides: [], gifs: [] };
			let saved: AgentStepsFile = file;
			Object.assign(window.electronAPI, {
				onAgentRequest: (callback: EditorListener) => {
					window.editorAgent = callback;
					return () => undefined;
				},
				loadCurrentProjectFile: async () => ({
					success: true,
					path: "/projects/demo.showrun",
					project: {
						version: 2,
						projectId: "demo",
						videoPath: `${location.origin}/tests/ui/fixtures/${take.video}`,
						editor: {
							clipRegions: [
								{ id: "clip-1", startMs: 0, endMs: take.endMs, speed: 1 },
							],
							padding: 0,
						},
					},
				}),
				takeSteps: {
					load: async () => saved,
					read: async () => saved,
					still: async () => [{ startMs: 400, endMs: take.secondMs - 100 }],
					change: async (_: string, { notes, chapters }: TakeStepsChange) => {
						const others = saved.steps.filter(({ action }) => action !== "chapter");
						saved = {
							...saved,
							steps: [
								...(chapters ?? []).map(({ id, note, startMs }) => ({
									id,
									action: "chapter" as const,
									note,
									startMs,
									endMs: startMs,
								})),
								...others.map((step) => ({
									...step,
									note: notes?.[step.id] ?? step.note,
								})),
							].sort((a, b) => a.startMs - b.startMs),
						};
						return saved;
					},
				},
				exportFolder: {
					saveGuide: async (folder: string, files: GuideFiles) => {
						window.written.guides.push({ folder, files });
						return `${folder}/guide.html`;
					},
				},
				writeExportedVideoToPath: async (_: ArrayBuffer, path: string) => {
					window.written.gifs.push(path);
					return { success: true, path };
				},
			});
		},
		{
			file: {
				version: 2,
				labelsRead: true,
				steps: steps(take.secondMs),
			} satisfies AgentStepsFile,
			take,
		},
	);
	await page.goto("/?windowType=editor");
	await expect(page.getByRole("button", { name: "Rename project" })).toHaveText("demo", {
		timeout: 20_000,
	});
	await expect.poll(async () => (await ask(page, { kind: "inspect" })).ready).toBe(true);
}

// biome-ignore lint/suspicious/noExplicitAny: agents get JSON.
type Answer = Record<string, any>;
type Command = Omit<EditorRequest, "root">;

const ask = (page: Page, command: Command) =>
	page.evaluate(
		(command) =>
			window.editorAgent(
				{ ...command, root: "/projects" } as EditorRequest,
				() => true,
			) as Promise<Answer>,
		command,
	);
async function edit(page: Page, edit: object) {
	const { revision } = await ask(page, { kind: "inspect" });
	return ask(page, { kind: "edit", revision, edit } as Command);
}
async function exported(page: Page, options: object) {
	const { revision } = await ask(page, { kind: "inspect" });
	const { jobId, error } = await ask(page, { kind: "export", revision, ...options } as Command);
	expect(error).toBeUndefined();
	const status = () => ask(page, { kind: "status", jobId } as Command);
	await expect.poll(async () => (await status()).state, { timeout: 30_000 }).not.toBe("running");
	return status();
}

test("an agent reads the steps, and cuts the waiting between them", async ({ page }) => {
	await openEditor(page, LONG);
	expect(await ask(page, { kind: "inspect" })).toMatchObject({ steps: 2, chapters: 1 });
	const before = await edit(page, { action: "steps", op: "read" });
	expect(before.steps).toEqual([
		{
			id: "open",
			does: "Click “New project”",
			note: "Every project begins here",
			atMs: 300,
			place: { x: 40, y: 45, width: 20, height: 10 },
		},
		{ id: "look", does: "Click “Website”", atMs: 5000 },
	]);

	const { cutMs } = await edit(page, { action: "steps", op: "cut_waiting" });
	expect(cutMs).toBeGreaterThan(2500);
	const { clips } = await ask(page, { kind: "inspect" });
	expect(clips.length).toBeGreaterThan(1);
	const after = await edit(page, { action: "steps", op: "read" });
	expect(after.steps[1].atMs).toBeCloseTo(5000 - cutMs, -1);
	// Whoever recorded it gets the same times.
	const { shown, isPreparing } = await ask(page, { kind: "steps" } as Command);
	expect(isPreparing).toBe(false);
	expect(shown.look.startMs).toBeCloseTo(after.steps[1].atMs, -1);
});

test("an agent writes notes and chapters, and makes captions, a guide and GIFs of them", async ({
	page,
}) => {
	test.setTimeout(90_000);
	await openEditor(page);
	const change = {
		notes: [{ id: "look", text: "It is there right away" }],
		chapters: [
			{ title: "Begin", startsWith: "open" },
			{ title: "See it", startsWith: "look" },
		],
	};
	expect(await edit(page, { action: "steps", op: "edit", ...change })).toEqual({
		notes: 1,
		chapters: 2,
	});
	const { chapters } = await edit(page, { action: "steps", op: "read" });
	expect(chapters).toMatchObject([
		{ title: "Begin", startsWith: "open", startMs: 0, endMs: 1300 },
		{ title: "See it", startsWith: "look", startMs: 1300, endMs: 1600 },
	]);
	expect(await edit(page, { action: "steps", op: "captions", replaceExisting: false })).toEqual({
		captions: 2,
	});

	const guide = await exported(page, {
		format: "guide",
		title: "First steps",
		outputPath: "/home/me/Showrun-1",
	});
	expect(guide).toMatchObject({
		state: "completed",
		path: "/home/me/Showrun-1",
		isFolder: true,
	});
	const [{ folder, files }] = await page.evaluate(() => window.written.guides);
	expect(folder).toBe("/home/me/Showrun-1");
	expect(files.markdown).toMatch(/^# First steps\n/);
	expect(files.markdown).toContain("## Begin");
	expect(files.markdown).toContain("It is there right away");

	const gifs = await exported(page, {
		format: "gif",
		perChapter: true,
		outputPath: "/home/me/Showrun-2",
		size: "medium",
		fps: 15,
		loop: true,
		optimize: false,
	});
	expect(gifs).toMatchObject({ state: "completed", isFolder: true });
	expect(await page.evaluate(() => window.written.gifs)).toEqual([
		"/home/me/Showrun-2/1 Begin.gif",
		"/home/me/Showrun-2/2 See it.gif",
	]);
});
