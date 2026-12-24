import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AgentStepAction } from "../../src/shared/agentSteps";
import type { ScreenPoint } from "../ipc/cursor/linuxWaylandPointer";
import type { AgentDesktop } from "./electronDesktop";
import { globalToImage, imageToGlobal, type Monitor } from "./hyprlandDesktop";
import { prepareOcrImage } from "./ocrImage";
import {
	boxCenter,
	describeLines,
	findText,
	parseTesseractTsv,
	runTesseract,
	type ScreenLine,
	scaleBox,
	splitLabels,
	type TesseractRunner,
	type TextBox,
} from "./screenText";
import type { StepDraft, StepRecorder } from "./stepLog";
import {
	describeStepsResult,
	MAX_STEPS,
	runSteps,
	type Step,
	type StepActions,
	stepSchema,
} from "./stepRunner";
import { neighbourOf } from "./steps/labels";

// Tools that keep a demo cheap: reading the screen as text, clicking a label
// by name and running several actions in one call. They suit free plans that
// count requests and local models that are weak at reading pixel positions
// or cannot take images at all.

export type ScreenshotSize = "small" | "medium" | "large";

/** Longest screenshot edge per size; large matches the original screenshots. */
export const SCREENSHOT_EDGES: Record<ScreenshotSize, number> = {
	small: 768,
	medium: 1024,
	large: 1568,
};

/** The monitor as screenshots of this size see it. */
export function withScreenshotEdge(monitor: Monitor, edge: number | undefined): Monitor {
	if (!edge) return monitor;
	return { ...monitor, imageScale: Math.min(1, edge / Math.max(monitor.width, monitor.height)) };
}

type Desktop = Pick<
	AgentDesktop,
	| "screenshot"
	| "cursor"
	| "moveTo"
	| "click"
	| "drag"
	| "scroll"
	| "typeText"
	| "pressKeys"
	| "focusWindow"
	| "windows"
>;

export type LiteToolContext = {
	desktop: Desktop;
	/** The named monitor, or the latest screenshot's, at the current screenshot size. */
	monitorFor(name?: string): Promise<Monitor>;
	/** Remembers which monitor later coordinates refer to. */
	rememberMonitor(monitor: Monitor): void;
	enqueue<T>(action: () => Promise<T>): Promise<T>;
	steps: StepRecorder;
	ocr?: TesseractRunner;
	prepare?: typeof prepareOcrImage;
	sleep?: (ms: number) => Promise<void>;
};

/** Optional on every action: the agent's words for what it is doing. */
export const noteArg = {
	note: z
		.string()
		.max(200)
		.optional()
		.describe("What this does, in a few words, for the video's captions"),
};
export const secretArg = z
	.boolean()
	.optional()
	.describe("True for passwords and other private text, which is then kept out of the step log");

/** How each batched step appears in the step log. start_step logs itself. */
const LOGGED_AS: Record<Step["do"], AgentStepAction | null> = {
	click: "click",
	double_click: "click",
	right_click: "click",
	click_text: "click",
	move: "move",
	drag: "drag",
	scroll: "scroll",
	type: "type",
	keys: "keys",
	wait: "wait",
	focus_window: "focus_window",
	start_step: null,
};

const textResult = (value: string) => ({ content: [{ type: "text" as const, text: value }] });
const failure = (error: unknown) => ({
	isError: true,
	content: [
		{ type: "text" as const, text: error instanceof Error ? error.message : String(error) },
	],
});

const monitorArg = {
	monitor: z
		.string()
		.optional()
		.describe("Monitor name; defaults to the monitor of the latest screenshot"),
};

/** Reads the monitor's text, with boxes in the monitor's screenshot pixels. */
export async function readMonitorText(
	context: LiteToolContext,
	monitor: Monitor,
): Promise<ScreenLine[]> {
	const capture = await context.desktop.screenshot(monitor, { scale: 1, format: "png" });
	const { image, scale } = await (context.prepare ?? prepareOcrImage)(capture);
	const lines = splitLabels(parseTesseractTsv(await (context.ocr ?? runTesseract)(image)));
	// OCR pixels → logical pixels → screenshot pixels.
	const factor = monitor.imageScale / scale;
	return lines.map((line) => ({
		...scaleBox(line, factor),
		words: line.words.map((word) => scaleBox(word, factor)),
	}));
}

export async function locateText(
	context: LiteToolContext,
	monitor: Monitor,
	text: string,
	nth: number,
): Promise<ScreenPoint & { label: string; box: TextBox; near?: ScreenLine }> {
	const lines = await readMonitorText(context, monitor);
	const matches = findText(lines, text);
	const match = matches[nth - 1];
	if (!match) {
		const seen = lines
			.slice(0, 12)
			.map((line) => `"${line.text}"`)
			.join(", ");
		throw new Error(
			matches.length
				? `"${text}" appears ${matches.length} time(s); there is no match number ${nth}`
				: `Could not find "${text}" on ${monitor.name}.${seen ? ` Visible text includes: ${seen}` : " No text was found."}`,
		);
	}
	const { x, y, width, height } = match;
	return {
		...boxCenter(match),
		label: match.text,
		box: { x, y, width, height },
		near: neighbourOf(lines, match),
	};
}

export function registerLiteTools(server: McpServer, context: LiteToolContext) {
	const sleep =
		context.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

	server.registerTool(
		"read_screen",
		{
			description:
				"Read the text on a monitor, each line with the (x, y) point to click it, in screenshot pixels. Costs no image, so it works with text-only models. Prefer it to screenshot when labels are enough.",
			inputSchema: monitorArg,
		},
		async ({ monitor: name }) => {
			try {
				return await context.enqueue(async () => {
					const monitor = await context.monitorFor(name);
					context.rememberMonitor(monitor);
					const lines = await readMonitorText(context, monitor);
					const width = Math.round(monitor.width * monitor.imageScale);
					const height = Math.round(monitor.height * monitor.imageScale);
					const cursor = globalToImage(monitor, await context.desktop.cursor());
					return textResult(
						`Monitor ${monitor.name}, ${width}x${height}. Cursor at (${cursor.x}, ${cursor.y}).\n${
							lines.length ? describeLines(lines) : "No text found."
						}`,
					);
				});
			} catch (error) {
				return failure(error);
			}
		},
	);

	const { steps } = context;
	/** Runs steps in one queue slot, logging each one that is part of a take. */
	const run = (list: Step[], name?: string) => {
		let draft: StepDraft = {};
		let acting = (): void => undefined;
		return runSteps(
			list,
			actionsFor(
				name,
				() => draft,
				() => acting(),
			),
			(step, work) => {
				const action = LOGGED_AS[step.do];
				if (!action) return work();
				return steps.record(action, step.note, (next, started) => {
					draft = next;
					acting = started;
					if (step.secret) next.secret = true;
					return work();
				});
			},
		);
	};

	const actionsFor = (
		name: string | undefined,
		draft: () => StepDraft,
		acting: () => void,
	): StepActions => {
		const at = async (point: ScreenPoint) =>
			imageToGlobal(await context.monitorFor(name), point);
		return {
			move: async (point) => {
				const to = await at(point);
				draft().at = to;
				await context.desktop.moveTo(to);
			},
			click: async (point, button, count) => {
				Object.assign(draft(), { button, count });
				if (point) {
					const to = await at(point);
					draft().at = to;
					await context.desktop.moveTo(to);
				} else if (steps.isLogging()) draft().at = await context.desktop.cursor();
				await context.desktop.click(button, count);
			},
			drag: async (from, to) => {
				const [start, end] = [await at(from), await at(to)];
				Object.assign(draft(), { at: start, to: end });
				await context.desktop.drag(start, end);
			},
			scroll: async (point, dx, dy) => {
				Object.assign(draft(), { dx, dy });
				if (point) {
					const to = await at(point);
					draft().at = to;
					await context.desktop.moveTo(to);
				}
				await context.desktop.scroll(dx, dy);
			},
			type: (value) => {
				draft().text = value;
				return context.desktop.typeText(value);
			},
			keys: (chord) => {
				draft().keys = chord;
				return context.desktop.pressKeys(chord);
			},
			wait: sleep,
			locateText: async (value, nth) => {
				const monitor = await context.monitorFor(name);
				context.rememberMonitor(monitor);
				const found = await locateText(context, monitor, value, nth);
				const onDesktop = ({ x, y, width, height }: TextBox): TextBox => {
					const start = imageToGlobal(monitor, { x, y });
					const end = imageToGlobal(monitor, { x: x + width, y: y + height });
					return { ...start, width: end.x - start.x, height: end.y - start.y };
				};
				const { label, box, near } = found;
				Object.assign(draft(), {
					label,
					box: onDesktop(box),
					...(near ? { near: { text: near.text, box: onDesktop(near) } } : {}),
				});
				acting();
				return found;
			},
			focusWindow: async (address) => {
				if (steps.isLogging()) {
					// Addresses change between runs; the title and app are what a
					// later take can look for.
					const match = (await context.desktop.windows()).find(
						(window) => window.address.toLowerCase() === address.toLowerCase(),
					);
					if (match)
						draft().window = {
							title: match.title,
							...(match.appClass ? { app: match.appClass } : {}),
						};
				}
				await context.desktop.focusWindow(address);
			},
			chapter: (title) => steps.chapter(title),
		};
	};

	server.registerTool(
		"click_text",
		{
			description:
				'Click a button, link or menu item by its visible label, such as "Save" or "Sign in". No coordinates needed.',
			inputSchema: {
				text: z.string().min(1).max(200),
				nth: z
					.number()
					.int()
					.min(1)
					.max(20)
					.default(1)
					.describe("Which match when the label appears more than once, 1 = first"),
				...monitorArg,
				...noteArg,
			},
		},
		async ({ text, nth, monitor, note }) => {
			try {
				return await context.enqueue(async () => {
					const result = await run([{ do: "click_text", text, nth, note }], monitor);
					if (result.failed) throw new Error(result.failed.message);
					return textResult(result.done[0]);
				});
			} catch (error) {
				return failure(error);
			}
		},
	);

	server.registerTool(
		"run_steps",
		{
			description: `Run up to ${MAX_STEPS} actions in one call, in order, stopping at the first failure. Saves requests on plans with limits. Actions: click, double_click, right_click (x, y), click_text (text), move (x, y), drag (x, y, to_x, to_y), scroll (dy, optional x, y), type (text), keys (keys), wait (ms), focus_window (window), start_step (text: a chapter title, while recording). Example: [{"do":"click_text","text":"Search"},{"do":"type","text":"hello"},{"do":"keys","keys":"enter"},{"do":"wait","ms":1000}]`,
			inputSchema: {
				steps: z.array(stepSchema).min(1).max(MAX_STEPS),
				then: z
					.enum(["nothing", "read_screen", "screenshot"])
					.default("nothing")
					.describe("What to send back after the steps, to save another call"),
				...monitorArg,
			},
		},
		async ({ steps: list, then, monitor: name }) => {
			try {
				return await context.enqueue(async () => {
					const result = await run(list, name);
					const summary = describeStepsResult(result);
					if (then === "nothing") {
						return result.failed
							? { ...textResult(summary), isError: true }
							: textResult(summary);
					}
					const monitor = await context.monitorFor(name);
					context.rememberMonitor(monitor);
					if (then === "read_screen") {
						const lines = await readMonitorText(context, monitor);
						return textResult(
							`${summary}\n\nScreen now:\n${lines.length ? describeLines(lines) : "No text found."}`,
						);
					}
					const image = await context.desktop.screenshot(monitor, { format: "jpeg" });
					return {
						content: [
							{ type: "text" as const, text: summary },
							{
								type: "image" as const,
								data: image.toString("base64"),
								mimeType: "image/jpeg",
							},
						],
					};
				});
			} catch (error) {
				return failure(error);
			}
		},
	);
}
