import { dump } from "js-yaml";
import type { AgentStepsTarget } from "../../src/shared/agentSteps";
import type { DemoScript, ScriptStep } from "./demoScript";
import type { Output } from "./outputs";
import { writeArea, writePlace, writeScroll, writeSize, writeTime } from "./scriptValues";

// Writes a demo script the way someone would write it by hand: one line for
// what a step does, and more lines only where there is more to say.

/** A text in one line, in quotes where YAML would read it as something else. */
export const inline = (text: string) =>
	// biome-ignore lint/suspicious/noControlCharactersInRegex: these are what has to be written in another way.
	/[\u0000-\u001f\u007f-\u009f\u2028\u2029\ufeff]/.test(text)
		? JSON.stringify(text)
		: dump(text, { lineWidth: -1 }).replace(/\n$/, "");

type Line = [name: string, text: string | undefined];

function writeRecord(target: AgentStepsTarget): Line[] {
	switch (target.kind) {
		case "window":
			return [
				["window", target.title],
				["app", target.app],
				["size", target.size && writeSize(target.size)],
			];
		case "screen":
			return [
				["screen", target.name],
				["area", target.area && writeArea(target.area)],
			];
		case "web":
			return [
				["web", target.url],
				["phone", target.device],
			];
	}
}

const KEYS: Record<string, string> = { pageup: "PageUp", pagedown: "PageDown" };

/** "ctrl+enter" as people write it. */
const writeKeys = (keys: string) =>
	keys
		.split(/\+(?!$)/)
		.map((key) => KEYS[key.toLowerCase()] ?? key.charAt(0).toUpperCase() + key.slice(1))
		.join("+");

const CLICKS = { right: "right click", middle: "middle click", left: "click" };

function writeStep(step: ScriptStep): Line[] {
	const { label, near, nearText, at, selector } = step;
	const note: Line = ["note", step.note];
	const place: Line[] = [
		["element", selector],
		// A label is found wherever it is.
		["at", at && !label && !selector ? writePlace(at) : undefined],
	];
	const target: Line[] = [["near", near?.text ?? nearText], ...place];
	switch (step.action) {
		case "chapter":
			return [["chapter", step.note]];
		case "click": {
			const { button = "left", count = 1 } = step;
			const verb = button === "left" && count > 1 ? "double click" : CLICKS[button];
			return [[verb, label ?? ""], ...target, note];
		}
		case "move":
			return [["point at", label ?? ""], ...target, note];
		case "drag":
			return [
				["drag", label ?? ""],
				...target,
				["to element", step.toSelector],
				["to", step.to && !step.toSelector ? writePlace(step.to) : undefined],
				note,
			];
		case "scroll":
			return [["scroll", writeScroll(step)], ["over", label], ...target, note];
		case "type":
			return step.secret
				? [["type private", step.private ?? "text"], ...place, note]
				: [["type", step.text ?? ""], ...place, note];
		case "keys":
			return [["press", writeKeys(step.keys ?? "")], note];
		case "wait":
			return [["wait", writeTime(step.durationMs ?? 0)], note];
		case "focus_window":
			return [["switch to", step.window?.title ?? ""], ["app", step.window?.app], note];
		case "select":
			return [["choose", step.value ?? ""], ["element", selector], note];
		case "navigate":
			return [["open", step.value ?? ""], note];
	}
}

function writeOutput(output: Output): Line[] {
	switch (output.kind) {
		case "video":
			return [
				["file", output.file],
				["size", output.size === "1080p" ? undefined : output.size],
				["fps", output.fps === 30 ? undefined : String(output.fps)],
			];
		case "guide":
			return [
				["file", `${output.file}/`],
				["title", output.title],
			];
		default:
			return [
				["file", output.kind === "chapters" ? `${output.file}/*.gif` : output.file],
				["size", output.size === "medium" ? undefined : output.size],
				["fps", output.fps === 15 ? undefined : String(output.fps)],
				["loop", output.loop ? undefined : "no"],
			];
	}
}

/** The lines that say something. The first of a step always stays, even without a text. */
const said = (lines: Line[]) => lines.filter(([, text], index) => index === 0 || text);

const write = ([name, text]: Line) => (text ? `${name}: ${inline(text)}` : `${name}:`);

const inList = (lines: Line[]) =>
	said(lines)
		.map((line, index) => `  ${index ? "  " : "- "}${write(line)}`)
		.join("\n");

/** The script as text, with a line above it for each of these comments. */
export function writeDemoScript(script: DemoScript, comments: readonly string[] = []): string {
	const { record, look, steps, outputs } = script;
	/** An empty line before each chapter makes a long script easier to read. */
	const list = steps
		.map(
			(step, index) =>
				(step.action === "chapter" && index ? "\n" : "") + inList(writeStep(step)),
		)
		.join("\n");
	const parts = [
		...(comments.length ? [comments.map((comment) => `# ${comment}`).join("\n")] : []),
		...(record
			? [
					`record:\n${said(writeRecord(record))
						.map((line) => `  ${write(line)}`)
						.join("\n")}`,
				]
			: []),
		...(look ? [`look: ${inline(look)}`] : []),
		`steps:\n${list}`,
		...(outputs?.length
			? [
					`outputs:\n${outputs
						.map((output) => {
							const lines = said(writeOutput(output));
							const [[, file = ""]] = lines;
							return lines.length > 1 ? inList(lines) : `  - ${inline(file)}`;
						})
						.join("\n")}`,
				]
			: []),
	];
	return `${parts.join("\n\n")}\n`;
}
