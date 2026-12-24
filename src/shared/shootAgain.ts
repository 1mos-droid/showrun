import type { AgentStepPoint, AgentStepsTarget, PlannedStep } from "./agentSteps";
import type { SavedDemoScript } from "./demoScript";
import type { ReshootReport } from "./reshootReport";
import { describeStep, inEnglish, type Words } from "./stepWords";

// Shooting a demo again: Showrun performs its steps on the real desktop,
// records them, and moves the edits of the last take to the new one. This is
// what the editor, the small question window, agents and the main process
// tell each other about it.

/** A part of a screen, from its top left, in points. */
export type ScreenPart = { x: number; y: number; width: number; height: number };

/** What to record. A window goes by its address from the window list. */
export type RecordingChoice = { screen: string; area?: ScreenPart } | { window: string };

export type ShootRequest = {
	projectPath: string;
	/** Private text by the step's id. A step without its text is left out. */
	texts?: Record<string, string>;
	/** The app has another language or look now: other labels in the same places are fine. */
	newLabels?: boolean;
	/** What to record, when it isn't what the last take shows. */
	record?: RecordingChoice;
};

/** What a take needs before it can be shot again. */
export type ShootPlan = {
	projectPath: string;
	/** The project's name. */
	name: string;
	/** How many steps it plays. */
	count: number;
	/** The steps that type text which was never saved, with the field they type in. */
	privateTexts: { id: string; index: number; field?: string }[];
	/** What the last take shows. Unknown for one that was recorded by hand. */
	target?: AgentStepsTarget;
	/** Read from the clicks of a take someone recorded by hand: typing isn't in it. */
	clicksOnly?: true;
	/** What could be recorded now. Missing while desktop control is off. */
	sources?: ShootSources;
};

export type ShootSources = {
	/** The system's own dialog asks what to record. */
	bySystem?: true;
	screens: { name: string; focused: boolean }[];
	windows: { address: string; title: string; app: string }[];
	/** What it records if nobody chooses. Missing when that isn't there now. */
	match?: RecordingChoice;
};

/** Why it can't go on by itself. */
export type ShootProblem =
	/**
	 * The app doesn't show what the first step needs. Nothing is being recorded
	 * yet. `maybe` is what the button could be called now.
	 */
	| { kind: "start"; maybe?: string }
	/** The button isn't on the screen. `maybe` is what it could be called now. */
	| { kind: "missing"; maybe?: string }
	/** The step before opened something in the last take, but nothing happened now. */
	| { kind: "nothing happened" }
	/** The window to record or to bring to the front isn't open. */
	| { kind: "window" }
	/** It was done outside what was recorded, so where isn't known. */
	| { kind: "outside" }
	/** Someone else moved the mouse. */
	| { kind: "mouse" }
	| { kind: "failed"; message: string };

export type ShootAnswer =
	/** Look again, after someone put it right. */
	| { do: "again" }
	/** Do it where it was, or go on as if all were well. */
	| { do: "same place" }
	| { do: "label"; label: string }
	/** At this place of the recording. */
	| { do: "point"; at: AgentStepPoint }
	| { do: "skip" }
	| { do: "stop" };

export type ShootQuestion = ShootProblem & {
	/** Counts up, so that an answer can't reach a later question. */
	id: number;
	step: PlannedStep;
	/** The app's window that is missing. */
	window?: string;
	/** What the last take showed right before this step. */
	picture?: { url: string; at?: AgentStepPoint };
	/** What makes sense to answer, the best first. */
	answers: ShootAnswer["do"][];
};

export type ShootPhase =
	/** Reads the last take. */
	| "reading"
	/** Looks for the app and starts to record. */
	| "starting"
	| "playing"
	/** The recording is over. The edits move to it. */
	| "saving"
	| "done"
	| "stopped"
	| "failed";

export type ShootStatus = {
	/** Counts up with every change. */
	version: number;
	phase: ShootPhase;
	/** Who started it, and answers its questions. With nobody there, a question ends it. */
	asks: "person" | "agent" | "nobody";
	projectPath: string;
	name: string;
	/** It records a web page in its own browser, so the editor stays open. */
	inBrowser?: true;
	/** 0 to 1, while it reads or saves. */
	progress?: number;
	/** The step it is at, counted from 1. */
	step?: { index: number; count: number; step: PlannedStep };
	question?: ShootQuestion;
	result?: { projectPath: string; report: ReshootReport };
	/** Why it failed. */
	message?: string;
	/** The person was told how it ended. */
	seen?: true;
};

/** What a window of Showrun can do with it. The project is always the one that is open. */
export type ShootAgainApi = {
	describe(): Promise<ShootPlan>;
	start(request: Omit<ShootRequest, "projectPath">): Promise<ShootStatus>;
	/** False when the question isn't open any more. */
	answer(id: number, answer: ShootAnswer): Promise<boolean>;
	/** Where the mouse is in the recording now, or null when it is outside. */
	pointer(): Promise<AgentStepPoint | null>;
	stop(): Promise<void>;
	status(): Promise<ShootStatus | null>;
	/** The end was shown to the person, so it isn't shown again. */
	seen(version: number): Promise<void>;
	onStatus(callback: (status: ShootStatus) => void): () => void;
	/** How high the small window with the question has to be. */
	setQuestionHeight(height: number): void;
	/** Saves the open project as a script. Asks where, and gives null when that was called off. */
	saveScript(title: string): Promise<SavedDemoScript | null>;
};

/** What such a window asks the main process. */
export type ShootCommand =
	| { do: "describe" }
	| { do: "start"; request: Omit<ShootRequest, "projectPath"> }
	| { do: "answer"; id: number; answer: ShootAnswer }
	| { do: "pointer" }
	| { do: "stop" }
	| { do: "status" }
	| { do: "seen"; version: number }
	| { do: "saveScript"; title: string };

export const isOver = ({ phase }: Pick<ShootStatus, "phase">) =>
	phase === "done" || phase === "stopped" || phase === "failed";

/** What is wrong, in a sentence or two. */
export function describeProblem(question: ShootQuestion, t: Words = inEnglish): string {
	switch (question.kind) {
		case "start": {
			const { maybe } = question;
			const { label } = question.step;
			if (label && maybe)
				return t(
					"shootAgain.problemStartRenamed",
					"“{{label}}” isn't on the screen. Is it called “{{maybe}}” now? If not, bring your app to where the demo starts.",
					{ label, maybe },
				);
			return label
				? t(
						"shootAgain.problemStartMissing",
						"“{{label}}” isn't on the screen. Bring your app to where the demo starts.",
						{ label },
					)
				: t(
						"shootAgain.problemStart",
						"Your app doesn't look like it did at the start of the demo. Bring it back to that point.",
					);
		}
		case "missing": {
			const { maybe } = question;
			const { label } = question.step;
			if (label && maybe)
				return t(
					"shootAgain.problemRenamed",
					"“{{label}}” isn't on the screen. Is it called “{{maybe}}” now?",
					{ label, maybe },
				);
			return label
				? t("shootAgain.problemMissing", "“{{label}}” isn't on the screen.", { label })
				: t("shootAgain.problemGone", "What this step clicks isn't on the screen.");
		}
		case "nothing happened":
			return t(
				"shootAgain.problemNothing",
				"The last step opened something before, but nothing happened now.",
			);
		case "window":
			return t("shootAgain.problemWindow", "“{{title}}” isn't open.", {
				title: question.window ?? question.step.window?.title ?? "",
			});
		case "outside":
			return t(
				"shootAgain.problemOutside",
				"This step was done outside the recorded part of the screen. Do it by hand, then go on.",
			);
		case "mouse":
			return t(
				"shootAgain.problemMouse",
				"The mouse was moved. Leave it alone, and Showrun goes on.",
			);
		case "failed":
			return question.message;
	}
}

/** "Step 3 of 12: Click “New project”" */
export function describePlace(
	{ index, count, step }: NonNullable<ShootStatus["step"]>,
	t: Words = inEnglish,
): string {
	return t("shootAgain.place", "Step {{index}} of {{total}}: {{step}}", {
		index,
		total: count,
		step: describeStep(step, t),
	});
}
