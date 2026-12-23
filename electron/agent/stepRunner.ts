import { z } from "zod";
import type { ScreenPoint } from "../ipc/cursor/linuxWaylandPointer";

// Runs several desktop actions from one request. Each tool call is one
// request against a plan's limit and one more turn for a slow local model,
// so a demo that clicks, types and presses keys one call at a time can run
// out partway. The schema is flat on purpose: small models fill in plain
// objects far more reliably than nested or one-of schemas.

export const MAX_STEPS = 30;
export const MAX_WAIT_MS = 10_000;

export const STEP_ACTIONS = [
	"click",
	"double_click",
	"right_click",
	"click_text",
	"move",
	"drag",
	"scroll",
	"type",
	"keys",
	"wait",
	"focus_window",
	"start_step",
] as const;

export const stepSchema = z.object({
	do: z.enum(STEP_ACTIONS).describe("What to do"),
	x: z.number().optional().describe("X in screenshot pixels"),
	y: z.number().optional().describe("Y in screenshot pixels"),
	to_x: z.number().optional().describe("drag: end X"),
	to_y: z.number().optional().describe("drag: end Y"),
	text: z
		.string()
		.max(10_000)
		.optional()
		.describe(
			"type: the text to type. click_text: the visible label to click. start_step: the chapter title",
		),
	keys: z.string().max(100).optional().describe('keys: a key or chord, such as "ctrl+s"'),
	dy: z.number().int().min(-50).max(50).optional().describe("scroll: notches, positive is down"),
	dx: z.number().int().min(-50).max(50).optional().describe("scroll: notches, positive is right"),
	ms: z.number().int().min(0).max(MAX_WAIT_MS).optional().describe("wait: milliseconds"),
	nth: z
		.number()
		.int()
		.min(1)
		.max(20)
		.optional()
		.describe("click_text: which match when the label appears more than once, 1 = first"),
	window: z.string().optional().describe("focus_window: the address from list_windows"),
	secret: z.boolean().optional().describe("type: private text, kept out of the step log"),
	note: z.string().max(200).optional().describe("What this does, for the video's captions"),
});

export type Step = z.infer<typeof stepSchema>;

export type StepActions = {
	move(at: ScreenPoint): Promise<void>;
	click(at: ScreenPoint | undefined, button: "left" | "right", count: number): Promise<void>;
	drag(from: ScreenPoint, to: ScreenPoint): Promise<void>;
	scroll(at: ScreenPoint | undefined, dx: number, dy: number): Promise<void>;
	type(text: string): Promise<void>;
	keys(chord: string): Promise<void>;
	wait(ms: number): Promise<void>;
	/** Where a label is, in screenshot pixels; throws when it is not on screen. */
	locateText(text: string, nth: number): Promise<ScreenPoint & { label: string }>;
	focusWindow(address: string): Promise<void>;
	/** Starts a chapter; false when nothing is being recorded. */
	chapter(title: string): boolean;
};

export type StepsResult = { done: string[]; failed?: { step: number; message: string } };

function pointOf(step: Step, required: boolean): ScreenPoint | undefined {
	if (step.x === undefined && step.y === undefined) {
		if (required) throw new Error(`"${step.do}" needs x and y`);
		return undefined;
	}
	if (step.x === undefined || step.y === undefined)
		throw new Error("Give both x and y, or neither");
	return { x: step.x, y: step.y };
}

async function runStep(step: Step, actions: StepActions): Promise<string> {
	switch (step.do) {
		case "click":
		case "double_click":
		case "right_click": {
			const at = pointOf(step, false);
			const button = step.do === "right_click" ? "right" : "left";
			const count = step.do === "double_click" ? 2 : 1;
			await actions.click(at, button, count);
			return `${step.do}${at ? ` at (${at.x}, ${at.y})` : ""}`;
		}
		case "click_text": {
			if (!step.text?.trim()) throw new Error('"click_text" needs text');
			const found = await actions.locateText(step.text, step.nth ?? 1);
			await actions.click(found, "left", 1);
			return `clicked "${found.label}" at (${found.x}, ${found.y})`;
		}
		case "move": {
			const at = pointOf(step, true) as ScreenPoint;
			await actions.move(at);
			return `moved to (${at.x}, ${at.y})`;
		}
		case "drag": {
			const from = pointOf(step, true) as ScreenPoint;
			if (step.to_x === undefined || step.to_y === undefined)
				throw new Error('"drag" needs to_x and to_y');
			await actions.drag(from, { x: step.to_x, y: step.to_y });
			return `dragged to (${step.to_x}, ${step.to_y})`;
		}
		case "scroll": {
			const at = pointOf(step, false);
			const dx = step.dx ?? 0;
			const dy = step.dy ?? 0;
			if (dx === 0 && dy === 0) throw new Error('"scroll" needs dy or dx');
			await actions.scroll(at, dx, dy);
			return `scrolled dx=${dx} dy=${dy}`;
		}
		case "type": {
			if (!step.text) throw new Error('"type" needs text');
			await actions.type(step.text);
			return `typed ${step.text.length} characters`;
		}
		case "keys": {
			if (!step.keys?.trim()) throw new Error('"keys" needs keys');
			await actions.keys(step.keys);
			return `pressed ${step.keys}`;
		}
		case "wait": {
			const ms = Math.min(MAX_WAIT_MS, step.ms ?? 500);
			await actions.wait(ms);
			return `waited ${ms} ms`;
		}
		case "focus_window": {
			if (!step.window) throw new Error('"focus_window" needs window');
			await actions.focusWindow(step.window);
			return `focused ${step.window}`;
		}
		case "start_step": {
			if (!step.text?.trim()) throw new Error('"start_step" needs text');
			return actions.chapter(step.text)
				? `started "${step.text}"`
				: "not recording, so no chapter was marked";
		}
	}
}

/** Runs steps in order and stops at the first one that fails. `around` sees each one run. */
export async function runSteps(
	steps: Step[],
	actions: StepActions,
	around: (step: Step, run: () => Promise<string>) => Promise<string> = (_step, run) => run(),
): Promise<StepsResult> {
	if (steps.length > MAX_STEPS) {
		return {
			done: [],
			failed: { step: 0, message: `At most ${MAX_STEPS} steps per call` },
		};
	}
	const done: string[] = [];
	for (const [index, step] of steps.entries()) {
		try {
			done.push(await around(step, () => runStep(step, actions)));
		} catch (error) {
			return {
				done,
				failed: {
					step: index + 1,
					message: error instanceof Error ? error.message : String(error),
				},
			};
		}
	}
	return { done };
}

export function describeStepsResult(result: StepsResult): string {
	const lines = result.done.map((line, index) => `${index + 1}. ${line}`);
	if (result.failed) {
		lines.push(
			`Stopped at step ${result.failed.step}: ${result.failed.message}. Later steps did not run.`,
		);
	}
	return lines.join("\n") || "No steps ran.";
}
