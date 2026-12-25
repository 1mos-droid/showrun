import {
	AGENT_STEPS_VERSION,
	type AgentStep,
	type AgentStepPoint,
	type AgentStepsFile,
	newStepId,
	type PlannedStep,
} from "../src/shared/agentSteps";
import { DemoError, desktop, type play, type Script, type Viewport } from "./agentDemoScript";

// Web demos keep their steps like any other take. What is played is the page's
// own elements, so the same page can be recorded again after it has changed.

type Played = Awaited<ReturnType<typeof play>>;
type DemoStep = Script["steps"][number];
type DemoTarget = Extract<DemoStep, { action: "drag" }>["to"];

const selectorOf = (target: DemoTarget) => (typeof target === "string" ? target : undefined);

/** A page's own elements are the surest, and then the words on them. */
function targetOf({ selector, label, near, nearText, at, box }: PlannedStep) {
	if (selector || !label) return selector ?? at;
	const beside = near?.text ?? nearText;
	return {
		label,
		...(beside ? { near: beside } : {}),
		...(at ? { at } : {}),
		// Only what was read in a picture has a box.
		...(box ? { isRead: true } : {}),
	};
}

/** The script for the next take. Chapters aren't played, so they are left out. */
export function demoFromPlan(url: string, plan: readonly PlannedStep[], device?: string): Script {
	const steps = plan.flatMap((step): DemoStep[] => {
		const target = targetOf(step);
		const to = step.toSelector ?? step.to;
		switch (step.action) {
			case "chapter":
				return [];
			case "move":
				if (target) return [{ action: "hover", target }];
				break;
			case "click":
				if (target && (step.button ?? "left") === "left" && (step.count ?? 1) === 1)
					return [{ action: "click", target }];
				break;
			case "drag":
				if (target && to)
					return [{ action: "drag", target, to, durationMs: step.durationMs ?? 900 }];
				break;
			case "type":
				if (step.text)
					return [{ action: "type", ...(target ? { target } : {}), text: step.text }];
				break;
			case "select":
				if (step.selector)
					return [{ action: "select", target: step.selector, value: step.value ?? "" }];
				break;
			case "scroll":
				return [
					{
						action: "scroll",
						deltaY: Math.round(step.dy ?? 0),
						...(step.dx ? { deltaX: Math.round(step.dx) } : {}),
					},
				];
			case "wait":
				return [{ action: "wait", durationMs: Math.round(step.durationMs ?? 0) }];
			case "navigate":
				if (step.value) return [{ action: "navigate", path: step.value }];
				break;
		}
		throw new DemoError(
			`A web demo can't play this step: ${[step.action, step.note && `(${step.note})`].filter(Boolean).join(" ")}.`,
		);
	});
	return { url, steps, ...(device ? { device } : {}) };
}

/**
 * The log of a recorded web demo. With `plan`, the steps that it played, they
 * keep their ids and notes, and its chapters start where their first step does.
 */
export function stepsOfDemo(
	script: Script,
	{ actions, samples }: Played,
	plan?: readonly PlannedStep[],
	size: Viewport = desktop,
): AgentStepsFile {
	/** Where the pointer was. */
	const placeAt = (ms: number): AgentStepPoint => {
		const { cx, cy } =
			[...samples].reverse().find((sample) => sample.timeMs <= ms) ?? samples[0];
		return { cx, cy };
	};
	const played = script.steps.map((step, index): Omit<AgentStep, "id"> => {
		const { startMs, endMs, pressMs, releaseMs = endMs } = actions[index];
		const times = {
			startMs: Math.round(startMs),
			endMs: Math.round(endMs),
			...(pressMs === undefined ? {} : { pressMs: Math.round(pressMs) }),
		};
		const at = placeAt(pressMs ?? endMs);
		const target = "target" in step ? step.target : undefined;
		const selector = target && selectorOf(target);
		const element = {
			at,
			...(selector ? { selector } : {}),
			...(typeof target === "object" && "label" in target ? { label: target.label } : {}),
		};
		switch (step.action) {
			case "hover":
				return { action: "move", ...times, ...element };
			case "click":
				return { action: "click", ...times, ...element, button: "left", count: 1 };
			case "drag": {
				const toSelector = selectorOf(step.to);
				const to = placeAt(releaseMs);
				return {
					action: "drag",
					...times,
					...element,
					to,
					...(toSelector ? { toSelector } : {}),
				};
			}
			case "type":
				return { action: "type", ...times, ...element, text: step.text };
			case "select":
				return { action: "select", ...times, ...element, value: step.value };
			case "scroll":
				return { action: "scroll", ...times, at, dx: step.deltaX ?? 0, dy: step.deltaY };
			case "wait":
				return { action: "wait", ...times };
			case "navigate":
				return { action: "navigate", ...times, value: step.path };
		}
	});
	const steps: AgentStep[] = [];
	let next = 0;
	for (const { id, action, note } of plan ??
		played.map(() => ({ id: newStepId() }) as PlannedStep)) {
		const named = { id, ...(note ? { note } : {}) };
		if (action === "chapter") {
			const startMs = played[next]?.startMs ?? played[played.length - 1]?.endMs ?? 0;
			steps.push({ ...named, action, startMs, endMs: startMs });
		} else steps.push({ ...named, ...played[next++] });
	}
	return {
		version: AGENT_STEPS_VERSION,
		target: {
			kind: "web",
			url: script.url,
			size: { width: size.width, height: size.height },
			...(script.device ? { device: script.device } : {}),
		},
		steps,
	};
}
