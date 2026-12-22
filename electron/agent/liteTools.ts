import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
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
	type TesseractRunner,
} from "./screenText";
import {
	describeStepsResult,
	MAX_STEPS,
	runSteps,
	type StepActions,
	stepSchema,
} from "./stepRunner";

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
>;

export type LiteToolContext = {
	desktop: Desktop;
	/** The named monitor, or the latest screenshot's, at the current screenshot size. */
	monitorFor(name?: string): Promise<Monitor>;
	/** Remembers which monitor later coordinates refer to. */
	rememberMonitor(monitor: Monitor): void;
	enqueue<T>(action: () => Promise<T>): Promise<T>;
	ocr?: TesseractRunner;
	prepare?: typeof prepareOcrImage;
	sleep?: (ms: number) => Promise<void>;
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
	const lines = parseTesseractTsv(await (context.ocr ?? runTesseract)(image));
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
): Promise<ScreenPoint & { label: string }> {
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
	return { ...boxCenter(match), label: match.text };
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

	const actionsFor = (name?: string): StepActions => {
		const at = async (point: ScreenPoint) =>
			imageToGlobal(await context.monitorFor(name), point);
		return {
			move: async (point) => context.desktop.moveTo(await at(point)),
			click: async (point, button, count) => {
				if (point) await context.desktop.moveTo(await at(point));
				await context.desktop.click(button, count);
			},
			drag: async (from, to) => context.desktop.drag(await at(from), await at(to)),
			scroll: async (point, dx, dy) => {
				if (point) await context.desktop.moveTo(await at(point));
				await context.desktop.scroll(dx, dy);
			},
			type: (value) => context.desktop.typeText(value),
			keys: (chord) => context.desktop.pressKeys(chord),
			wait: sleep,
			locateText: async (value, nth) => {
				const monitor = await context.monitorFor(name);
				context.rememberMonitor(monitor);
				return locateText(context, monitor, value, nth);
			},
			focusWindow: (address) => context.desktop.focusWindow(address),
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
			},
		},
		async ({ text, nth, monitor }) => {
			try {
				return await context.enqueue(async () => {
					const result = await runSteps(
						[{ do: "click_text", text, nth }],
						actionsFor(monitor),
					);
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
			description: `Run up to ${MAX_STEPS} actions in one call, in order, stopping at the first failure. Saves requests on plans with limits. Actions: click, double_click, right_click (x, y), click_text (text), move (x, y), drag (x, y, to_x, to_y), scroll (dy, optional x, y), type (text), keys (keys), wait (ms), focus_window (window). Example: [{"do":"click_text","text":"Search"},{"do":"type","text":"hello"},{"do":"keys","keys":"enter"},{"do":"wait","ms":1000}]`,
			inputSchema: {
				steps: z.array(stepSchema).min(1).max(MAX_STEPS),
				then: z
					.enum(["nothing", "read_screen", "screenshot"])
					.default("nothing")
					.describe("What to send back after the steps, to save another call"),
				...monitorArg,
			},
		},
		async ({ steps, then, monitor: name }) => {
			try {
				return await context.enqueue(async () => {
					const result = await runSteps(steps, actionsFor(name));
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
