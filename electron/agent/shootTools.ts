import { existsSync } from "node:fs";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SavedDemoScript } from "../../src/shared/demoScript";
import type { ReshootReport } from "../../src/shared/reshootReport";
import {
	describePlace,
	describeProblem,
	isOver,
	type ShootAnswer,
	type ShootPlan,
	type ShootQuestion,
	type ShootStatus,
} from "../../src/shared/shootAgain";
import { describeStep } from "../../src/shared/stepWords";
import type { ScreenPoint } from "../ipc/cursor/linuxWaylandPointer";
import type { AgentDesktop } from "./electronDesktop";
import { describeSources } from "./recordingControl";
import type { StepRecorder } from "./stepLog";
import type { ShootAgain } from "./steps/shootAgain";

// "Shoot again" for agents: one tool to start it, one to wait for it, and one
// to answer when a step can't be done.

export type OpenProject = { path: string | null; isUnsaved: boolean };

export type ShootService = {
	session: ShootAgain;
	/** The project in the editor, once it has saved what it can. */
	openProject(): OpenProject | Promise<OpenProject>;
	/** Writes a project as a script that can be shot from the command line. */
	saveScript(projectPath: string, file: string): Promise<SavedDemoScript>;
};

/** How long a call waits before it says how far things are. */
const WAIT_MS = 45_000;

const BUSY =
	"Showrun is shooting a demo again and uses the mouse and keyboard now. Call shoot_status to wait for it, or shoot_stop to end it.";

/**
 * Keeps agents away from the mouse while a demo is played. What they do to
 * answer a question isn't part of the demo, so it isn't logged.
 */
export function guardSteps(steps: StepRecorder, session: ShootAgain): StepRecorder {
	return {
		...steps,
		async record(action, note, work) {
			if (session.isPlaying()) throw new Error(BUSY);
			if (session.isAsking()) return work({}, () => undefined);
			return steps.record(action, note, work);
		},
		chapter(title, id) {
			return !session.isPlaying() && !session.isAsking() && steps.chapter(title, id);
		},
	};
}

const WHAT_ANSWERS_DO: Record<ShootAnswer["do"], string> = {
	again: "again: look once more, after you or the user put it right",
	"same place": "same_place: go on anyway, at the place it had",
	label: "label: it has another name now, given as label",
	point: "point: it is at x and y of the latest screenshot",
	skip: "skip: leave this step out",
	stop: "stop: end it and keep the old project",
};

function describeQuestion(question: ShootQuestion, place: string) {
	const answers = question.answers.map((answer) => `- ${WHAT_ANSWERS_DO[answer]}`);
	const state =
		question.kind === "start" || question.kind === "window"
			? ""
			: " The recording waits meanwhile.";
	return `Question ${question.id}, ${place}: ${describeProblem(question)}${state}\nTake a screenshot to see it, then call shoot_answer with question ${question.id} and one of these:\n${answers.join("\n")}`;
}

function describeReport({ notes, lengthMs }: ReshootReport) {
	const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
	const list = (check: boolean) =>
		notes.filter((note) => (note.check === true) === check).map(({ text }) => `- ${text}`);
	const toCheck = list(true);
	return [
		`Length: ${seconds(lengthMs.after)}, before ${seconds(lengthMs.before)}.`,
		...(toCheck.length ? ["Check these with the user:", ...toCheck] : []),
		...list(false),
	].join("\n");
}

export function describeShoot(status: ShootStatus | null): string {
	if (!status) return "No demo is being shot again.";
	const { phase, name, progress, step, question, result, message } = status;
	const share = progress === undefined ? "" : `, ${Math.round(progress * 100)}%`;
	const place = step ? describePlace(step) : "before the first step";
	if (question)
		return describeQuestion(
			question,
			step ? place : `before the first step (${describeStep(question.step)})`,
		);
	const wait = "Call shoot_status to wait for it.";
	switch (phase) {
		case "reading":
			return `Reading the last take of "${name}"${share}. ${wait}`;
		case "starting":
			return `Starting to record. ${wait}`;
		case "playing":
			return `${step ? place : "Recording"}. ${wait}`;
		case "saving":
			return `The steps are done. Moving the edits to the new recording${share}. ${wait}`;
		case "done":
			return `Done. The new project is ${result?.projectPath}. The old one is unchanged.\n${result ? describeReport(result.report) : ""}`;
		case "stopped":
			return `Stopped ${step ? `at step ${step.index} of ${step.count}` : "before the first step"}. The old project is unchanged.`;
		case "failed":
			return `It didn't work: ${message ?? "unknown reason"}\nThe old project is unchanged.`;
	}
}

/** What is still to be done before a take can be shot again, or null. */
async function whatIsMissing(
	plan: ShootPlan,
	texts: Record<string, string>,
	hasChoice: boolean,
	desktop: AgentDesktop,
): Promise<string | null> {
	const missing = plan.privateTexts.filter(({ id }) => texts[id] === undefined);
	if (missing.length)
		return `This demo types private text that was never saved. Ask the user for it, then call shoot_again with private_texts, by these ids. An empty text leaves the step out.\n${missing
			.map(
				({ id, index, field }) => `- "${id}": step ${index}${field ? `, in ${field}` : ""}`,
			)
			.join("\n")}`;
	if (plan.target?.kind === "web" || hasChoice || plan.sources?.match) return null;
	if (plan.target?.kind === "window")
		return `This demo shows the window "${plan.target.title}", which isn't open. Open the app, or pass the window that shows it now.\n${await describeSources(desktop)}`;
	return `Showrun doesn't know what this demo shows. Pass the screen or window to record.\n${await describeSources(desktop)}`;
}

function describeScript({ path, command, variables, isTargetUnknown }: SavedDemoScript) {
	return [
		`Saved ${path}. Shoot it again with: ${command}`,
		...(variables.length
			? [`Its private text comes from the environment: ${variables.join(", ")}.`]
			: []),
		...(isTargetUnknown
			? [
					'Showrun doesn\'t know what this recording shows. Set "record" in it, like "window: My App".',
				]
			: []),
	].join("\n");
}

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });

async function reply(work: () => Promise<string>) {
	try {
		return text(await work());
	} catch (error) {
		return { isError: true, ...text(error instanceof Error ? error.message : String(error)) };
	}
}

export function registerShootTools(
	server: McpServer,
	{
		service: { session, openProject, saveScript },
		desktop,
		toDesktop,
		waitMs = WAIT_MS,
	}: {
		service: ShootService;
		desktop: AgentDesktop;
		/** From pixels of the latest screenshot. */
		toDesktop(monitor: string | undefined, at: ScreenPoint): Promise<ScreenPoint>;
		waitMs?: number;
	},
) {
	const settled = async () => describeShoot(await session.settled(waitMs));
	/** The given project, or the open one. */
	const chosen = async (project: string | undefined) => {
		const { path: open, isUnsaved } = await openProject();
		const projectPath = project ?? open;
		if (!projectPath) throw new Error("No project is open. Pass the path of one as project.");
		return { projectPath, isUnsaved, isOpen: projectPath === open };
	};
	const UNSAVED = "The project in the editor has changes that aren't saved. Save them first.";

	server.registerTool(
		"shoot_again",
		{
			description:
				"Record a demo once more, after the app changed: Showrun performs the steps of the last take on the real desktop, finds buttons that moved, and makes a new project with the same cuts, zooms, notes and captions. The old project stays as it is. It uses the mouse and keyboard, so ask the user first, and have the app open where the demo starts. Returns when it is done or has a question for shoot_answer.",
			inputSchema: {
				project: z
					.string()
					.optional()
					.describe("Path of a .showrun project; defaults to the one open in the editor"),
				private_texts: z
					.record(z.string(), z.string().max(10_000))
					.optional()
					.describe("Private text by step id, when the demo needs it"),
				new_labels: z
					.boolean()
					.default(false)
					.describe(
						"The app has another language now: accept other labels in the same places",
					),
				screen: z.string().optional().describe("Record this monitor instead"),
				window: z
					.string()
					.optional()
					.describe("Record this window instead, by its address from list_windows"),
			},
		},
		({ project, private_texts = {}, new_labels, screen, window }) =>
			reply(async () => {
				const { projectPath, isUnsaved } = await chosen(project);
				// Its window makes room for the recording, and shows the new take afterwards.
				if (isUnsaved) throw new Error(UNSAVED);
				if (screen && window) throw new Error("Give either screen or window, not both.");
				const missing = await whatIsMissing(
					await session.describe(projectPath),
					private_texts,
					Boolean(screen || window),
					desktop,
				);
				if (missing) throw new Error(missing);
				await session.start(
					{
						projectPath,
						texts: private_texts,
						newLabels: new_labels,
						...(screen ? { record: { screen } } : window ? { record: { window } } : {}),
					},
					"agent",
				);
				return settled();
			}),
	);

	server.registerTool(
		"shoot_status",
		{
			description:
				"Wait for shoot_again: up to 45 seconds, or until it is done or has a question for shoot_answer.",
		},
		() => reply(settled),
	);

	server.registerTool(
		"shoot_answer",
		{
			description:
				"Answer a question of shoot_again. You may use the mouse and keyboard before, for example to open the right page; that doesn't get into the video.",
			inputSchema: {
				question: z.number().int().describe("The number of the question"),
				answer: z.enum(["again", "same_place", "label", "point", "skip", "stop"]),
				label: z
					.string()
					.trim()
					.min(1)
					.max(200)
					.optional()
					.describe("For label: its new name"),
				x: z.number().optional().describe("For point: X in screenshot pixels"),
				y: z.number().optional().describe("For point: Y in screenshot pixels"),
				monitor: z
					.string()
					.optional()
					.describe("Monitor name; defaults to the monitor of the latest screenshot"),
			},
		},
		({ question, answer, label, x, y, monitor }) =>
			reply(async () => {
				let given: ShootAnswer;
				if (answer === "label") {
					if (!label) throw new Error("Give the new name as label.");
					given = { do: "label", label };
				} else if (answer === "point") {
					if (x === undefined || y === undefined) throw new Error("Give both x and y.");
					const at = session.pointAt(await toDesktop(monitor, { x, y }));
					if (!at) throw new Error("That is outside the recorded part of the screen.");
					given = { do: "point", at };
				} else given = { do: answer === "same_place" ? "same place" : answer };
				if (!session.answer(question, given))
					throw new Error(
						`Question ${question} isn't open any more. ${describeShoot(session.status())}`,
					);
				return settled();
			}),
	);

	server.registerTool(
		"save_as_script",
		{
			description:
				'Save a demo as files that belong into the repository of the app it shows: a readable script (demo.yaml) with its steps, the project with its edits (demo.showrun) and a small copy of the recording (demo-take/). "showrun shoot demo.yaml" then makes the video again from the command line, also in CI. Private text is not in it.',
			inputSchema: {
				file: z
					.string()
					.describe(
						"Absolute path of the script, ending with .yaml. Its folder has to be there",
					),
				project: z
					.string()
					.optional()
					.describe("Path of a .showrun project; defaults to the one open in the editor"),
				overwrite: z
					.boolean()
					.default(false)
					.describe("Replace the script that is there, but keep the outputs it names"),
			},
		},
		({ file, project, overwrite }) =>
			reply(async () => {
				const { projectPath, isUnsaved, isOpen } = await chosen(project);
				if (isOpen && isUnsaved) throw new Error(UNSAVED);
				if (!overwrite && existsSync(file))
					throw new Error(`${file} is there already. Pass overwrite to replace it.`);
				return describeScript(await saveScript(projectPath, file));
			}),
	);

	server.registerTool(
		"shoot_stop",
		{ description: "End shoot_again. The old project stays as it is." },
		() =>
			reply(async () => {
				const status = session.status();
				if (!status || isOver(status)) return describeShoot(status);
				session.stop();
				return settled();
			}),
	);
}
