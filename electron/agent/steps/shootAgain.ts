import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
	type AgentStepPoint,
	agentStepsPath,
	type PlannedStep,
} from "../../../src/shared/agentSteps";
import {
	describePlace,
	describeProblem,
	isOver,
	type RecordingChoice,
	type ShootAnswer,
	type ShootPlan,
	type ShootProblem,
	type ShootQuestion,
	type ShootRequest,
	type ShootStatus,
} from "../../../src/shared/shootAgain";
import type { ScreenPoint } from "../../ipc/cursor/linuxWaylandPointer";
import type { AgentDesktop } from "../electronDesktop";
import { type RecordingControl, waitFor } from "../recordingControl";
import type { TextBox } from "../screenText";
import type { StepRecorder } from "../stepLog";
import { findSources, giveSize, guessSize, placeOfChoice } from "./findSource";
import {
	type LastTake,
	loadLastTake,
	placeInPlan,
	privateTexts,
	type ReadTake,
	readLastTake,
	warmUp,
} from "./lastTake";
import { createFirstProject, createNextTake } from "./nextTake";
import { type PlayQuestion, PlayStopped, PlayUnanswered, playSteps } from "./player";
import { lookAtScreen } from "./screenNow";
import { checkStart, firstStep } from "./startCheck";
import { createTakeClock } from "./takeClock";
import { probeTake } from "./takeSteps";

// Shoots a demo again, from the button to the new project: reads the last take,
// finds the app, records while it performs the steps, and builds a project
// around the new recording. Someone else opens and closes the windows for it.

export type ShootConnection = { desktop: AgentDesktop; control: RecordingControl };

export type ShootParts = {
	/** Logs what it does, as for an agent. */
	steps: StepRecorder;
	/** Whether anything is being recorded, by whomever. */
	isRecording(): boolean;
	/** Whether the recording stands still. */
	isPaused(): boolean;
	/** The recorded part of the desktop, once it is known. */
	recordedArea(): TextBox | null;
	/** The recording bar. */
	bar: {
		/** Puts the editor away. Done when the bar is there instead. */
		open(): Promise<void>;
		/** Back to the editor, when nothing was recorded. */
		close(): void;
		/** False once a countdown was called off. */
		isBusy(): Promise<boolean>;
		pause(): Promise<void>;
		resume(): Promise<void>;
	};
	/** Records a demo of a web page and returns its video, which is next to this one if given. */
	recordWebPage(
		url: string,
		plan: PlannedStep[],
		beside: string | undefined,
		signal: AbortSignal,
		/** The built-in phone the page was shown on, if it was. */
		device?: string,
	): Promise<string>;
	/** Where projects go when the old one's folder can't be written to. */
	projectsDir(): Promise<string>;
	addToLibrary(projectPath: string): Promise<unknown>;
	/** Stand-ins for tests. */
	work?: Partial<typeof work>;
};

const work = {
	loadLastTake,
	warmUp,
	readLastTake,
	lookAtScreen,
	playSteps,
	createNextTake,
	createFirstProject,
	probeTake,
	/** How long the app has to look right before it asks. */
	patienceMs: 5000,
};

/** How a script is played. Nobody chooses this in a window. */
export type ScriptSettings = {
	last: LastTake;
	/** Plays it without recording it, to see whether it still works. */
	isRehearsal?: boolean;
	/** For an app that starts at the same time, on a slow computer. */
	patience?: { startMs: number; stepMs: number };
	/** Nobody can answer this, so it ends here. The screen still shows it. */
	onProblem?(question: ShootProblem): Promise<void>;
};

/** The window with the question is gone after this. */
const WINDOW_GONE_MS = 250;
/** How long the recorder has to finish its file. */
const HAND_OVER_MS = 10 * 60_000;

/** Thrown when the recording ended before the last step. */
class RecordingEnded extends Error {}

/** What makes sense to answer, the best first. */
const ANSWERS: Record<ShootProblem["kind"], ShootAnswer["do"][]> = {
	start: ["again", "label", "point", "same place", "skip", "stop"],
	missing: ["again", "same place", "label", "point", "skip", "stop"],
	"nothing happened": ["again", "same place", "skip", "stop"],
	window: ["again", "skip", "stop"],
	outside: ["skip", "point", "stop"],
	mouse: ["again", "stop"],
	failed: ["again", "skip", "stop"],
};

type Session = {
	last: LastTake;
	script?: ScriptSettings;
	request: ShootRequest;
	abort: AbortController;
	signal: AbortSignal;
	open?: { question: ShootQuestion; resolve(answer: ShootAnswer): void; close(): void };
	/** The recording bar is there instead of the editor, and the mouse is its own. */
	isOnDesktop?: true;
	/** What will be recorded, before it is. */
	area?: TextBox;
	/** Every step was done. */
	isDone?: true;
	/** Its recording runs, or is on its way here. */
	isRecorded: boolean;
	/** Whether the whole demo was played, once that is over. */
	played: Promise<boolean>;
	settle(isWhole: boolean): void;
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Which step can't be done and why, for someone who wasn't there. */
function sayUnanswered(
	plan: readonly PlannedStep[],
	problem: ShootProblem & { step: PlannedStep; window?: string },
): string {
	const { step } = problem;
	const index = plan.findIndex(({ id }) => id === step.id);
	const place = index < 0 ? "" : `${describePlace({ ...placeInPlan(plan, index), step })}\n`;
	return `${place}${describeProblem({ ...problem, id: 0, answers: [] })}`;
}

export function createShootAgain(parts: ShootParts) {
	const {
		loadLastTake,
		warmUp,
		readLastTake,
		lookAtScreen,
		playSteps,
		createNextTake,
		createFirstProject,
		probeTake,
		patienceMs,
	} = { ...work, ...parts.work };
	let connection: ShootConnection | null = null;
	let session: Session | null = null;
	let status: ShootStatus | null = null;
	let isStarting = false;
	let questions = 0;
	const listeners = new Set<(status: ShootStatus) => void>();
	const warm = new Set<string>();

	function change(of: Session, patch: Partial<ShootStatus>) {
		if (of !== session || !status) return;
		status = { ...status, ...patch, version: status.version + 1 };
		for (const listener of listeners) listener(status);
	}

	async function ask(
		of: Session,
		problem: ShootProblem & { step: PlannedStep; window?: string },
		{ answers = ANSWERS[problem.kind], picture }: Partial<Asking> = {},
	): Promise<ShootAnswer> {
		of.signal.throwIfAborted();
		if (status?.asks === "nobody") {
			await of.script
				?.onProblem?.(problem)
				.catch((error) => console.warn("Could not show the problem:", error));
			throw new PlayUnanswered(sayUnanswered(of.last.plan, problem));
		}
		const id = ++questions;
		// Where the system hides the pointer from apps, nobody can point at something.
		const canPoint = status?.asks === "agent" || connection?.desktop.sourcePicker !== "system";
		const question: ShootQuestion = {
			...problem,
			id,
			answers: answers.filter((answer) => canPoint || answer !== "point"),
		};
		const answered = new Promise<ShootAnswer>((resolve, reject) => {
			const giveUp = () => reject(of.signal.reason);
			of.signal.addEventListener("abort", giveUp, { once: true });
			const close = () => of.signal.removeEventListener("abort", giveUp);
			of.open = { question, resolve, close };
		});
		change(of, { question });
		// Reading it takes a moment, so it comes in later.
		void picture?.().then(
			(url) => {
				if (of.open?.question !== question) return;
				const { at } = problem.step;
				change(of, {
					question: { ...question, picture: { url, ...(at ? { at } : {}) } },
				});
			},
			(error) => console.warn("Could not show the last take:", error),
		);
		try {
			const answer = await answered;
			if (answer.do === "stop") throw new PlayStopped();
			return answer;
		} finally {
			of.open?.close();
			of.open = undefined;
			change(of, { question: undefined });
			// Before anything looks at the screen again.
			await sleep(WINDOW_GONE_MS);
		}
	}

	/** What to record. Asks for the window when it isn't open. */
	async function choose(
		of: Session,
		desktop: AgentDesktop,
		read: ReadTake,
		step: PlannedStep,
	): Promise<RecordingChoice> {
		const { target } = of.last.file;
		const { record } = of.request;
		/** The app may be starting right now. */
		const deadline = Date.now() + (of.script?.patience?.startMs ?? 0);
		for (;;) {
			const { match, windows } = await findSources(desktop, target, read.videoSize);
			const choice = record ?? match;
			if (choice && "screen" in choice) return choice;
			if (choice && windows.some(({ address }) => address === choice.window)) return choice;
			if (record || target?.kind !== "window")
				throw new Error(
					record
						? "The window to record isn't open any more."
						: "Showrun doesn't know what this demo recorded. Choose a screen or a window.",
				);
			if (Date.now() < deadline) {
				await sleep(500, undefined, { signal: of.signal });
				continue;
			}
			await ask(
				of,
				{ kind: "window", window: target.title, step },
				{ answers: ["again", "stop"] },
			);
		}
	}

	/** Begins to record. A countdown that someone calls off ends it all. */
	async function record(of: Session, control: RecordingControl, choice: RecordingChoice) {
		if (parts.isRecording()) throw new Error("Something else is being recorded now.");
		const calledOff = new AbortController();
		let [isAsking, wasBusy, idle] = [false, false, 0];
		const watch = setInterval(async () => {
			if (isAsking) return;
			isAsking = true;
			const isBusy = await parts.bar.isBusy().catch(() => true);
			isAsking = false;
			wasBusy ||= isBusy;
			idle = isBusy || !wasBusy || parts.isRecording() ? 0 : idle + 1;
			if (idle >= 3) calledOff.abort();
		}, 500);
		try {
			await control.start(
				choice,
				{ withoutPerson: true },
				AbortSignal.any([of.signal, calledOff.signal]),
			);
			of.isRecorded = true;
		} catch (error) {
			of.isRecorded = await hasBegunAnyway();
			of.signal.throwIfAborted();
			throw calledOff.signal.aborted ? new PlayStopped() : error;
		} finally {
			clearInterval(watch);
		}
	}

	/** Whether a start that was called off led to a recording, which has to end then. */
	async function hasBegunAnyway(): Promise<boolean> {
		const deadline = Date.now() + 10_000;
		while (!parts.isRecording()) {
			const isBusy = await parts.bar.isBusy().catch(() => false);
			if (!isBusy || Date.now() > deadline) break;
			await sleep(100);
		}
		return parts.isRecording();
	}

	/** Everything up to the last step. Throws when it was stopped or can't go on. */
	async function shoot(of: Session, { desktop, control }: ShootConnection) {
		const { last, request, signal, script } = of;
		const read = await readLastTake(
			last,
			(share) => change(of, { progress: share * 0.7 }),
			signal,
		);
		const choice = await choose(of, desktop, read, firstStep(read.plan) ?? read.plan[0]);
		const window = "window" in choice ? choice.window : undefined;
		const place = await placeOfChoice(desktop, choice);
		const monitors = await desktop.monitors();
		const size =
			read.size ??
			(read.videoSize ? guessSize(read.videoSize, place, monitors) : (place ?? monitors[0]));
		const old = await read.look(size, (share) => change(of, { progress: 0.7 + share * 0.3 }));
		signal.throwIfAborted();

		change(of, { phase: "starting", progress: undefined });
		of.isOnDesktop = true;
		if (!script?.isRehearsal) await parts.bar.open();
		if (window) {
			await desktop.focusWindow(window);
			await giveSize(desktop, window, size);
		}
		/** Null for a window on a desktop that doesn't tell where it is. */
		const placeNow = () => placeOfChoice(desktop, choice);
		const { newLabels } = request;
		const renamed = new Map<string, string>();
		let play = { plan: read.plan, old };
		if (await placeNow())
			play = await checkStart({
				...play,
				...{ newLabels, renamed, desktop, signal },
				patienceMs: script?.patience?.startMs ?? patienceMs,
				async look() {
					const area = await placeNow();
					if (!area) throw new Error("The window to record isn't open any more.");
					of.area = area;
					return lookAtScreen({ desktop }, area);
				},
				ask: (problem) =>
					ask(of, problem, problem.kind === "start" ? { picture: read.picture } : {}),
			});
		const from = await placeNow();
		if (from && read.start)
			await desktop.moveTo({
				x: from.x + read.start.cx * from.width,
				y: from.y + read.start.cy * from.height,
			});

		if (!script?.isRehearsal) {
			await record(of, control, choice);
			await waitFor(() => parts.recordedArea() !== null, 3000, signal);
		}
		change(of, { phase: "playing" });
		const clock = createTakeClock(signal);
		let isAsking = false;
		const watch = setInterval(() => {
			if (script?.isRehearsal) return;
			if (!parts.isRecording()) of.abort.abort(new RecordingEnded());
			// Someone paused the recording themselves.
			clock.hold(parts.isPaused() && !isAsking);
		}, 100);
		try {
			await playSteps({
				...play,
				size,
				reactions: read.reactions,
				pace: read.pace,
				texts: new Map(Object.entries(request.texts ?? {})),
				newLabels,
				renamed,
				desktop,
				patienceMs: script?.patience?.stepMs,
				isScript: script !== undefined,
				look: async () => {
					const area = script?.isRehearsal
						? await placeNow()
						: (parts.recordedArea() ?? from);
					if (!area) throw new Error("Showrun doesn't know which part is recorded.");
					return lookAtScreen({ desktop }, area);
				},
				window,
				steps: parts.steps,
				async pause() {
					if (script?.isRehearsal) return;
					isAsking = true;
					// Without it the waiting is only cut out later.
					await parts.bar.pause().catch((error) => console.warn(messageOf(error)));
				},
				async resume() {
					if (script?.isRehearsal) return;
					await parts.bar.resume().catch((error) => console.warn(messageOf(error)));
					isAsking = false;
				},
				ask: (question) => ask(of, question, askingFor(question, read)),
				onStep(step, index) {
					if (step.action === "chapter") return;
					change(of, { step: { ...placeInPlan(play.plan, index), step } });
				},
				onDone: () => {
					of.isDone = true;
				},
				signal,
				clock,
			});
		} finally {
			clearInterval(watch);
		}
	}

	type Asking = { answers: ShootAnswer["do"][]; picture(): Promise<string> };

	function askingFor({ kind, step }: PlayQuestion, { picture }: ReadTake): Partial<Asking> {
		const canBeThere = step.at !== undefined || kind !== "missing";
		return {
			answers: ANSWERS[kind].filter((answer) => canBeThere || answer !== "same place"),
			...(!picture || kind === "mouse" || kind === "window" || kind === "failed"
				? {}
				: { picture: () => picture(step) }),
		};
	}

	/** Shoots it, stops the recording, and waits for the new project. */
	async function run(of: Session, connected: ShootConnection) {
		let problem: unknown;
		try {
			await shoot(of, connected);
		} catch (error) {
			problem = of.signal.aborted ? of.signal.reason : error;
			// Stopped by hand, but not before all was done.
			if (problem instanceof RecordingEnded && of.isDone) problem = undefined;
		}
		const isWhole = problem === undefined;
		if (isWhole) change(of, { phase: "saving", progress: 0, step: undefined });
		of.settle(isWhole);
		if (isWhole && of.script?.isRehearsal)
			return change(of, { phase: "done", progress: undefined });
		if (parts.isRecording() && of.isRecorded) {
			const isStopped = await connected.control.stop();
			if (!isStopped) problem ??= new Error("The recording didn't stop.");
		} else if (of.isOnDesktop && !of.isRecorded && !of.script?.isRehearsal) parts.bar.close();
		if (problem !== undefined) return end(of, problem);
		if (!(await waitFor(() => !of.isRecorded || isOver(statusOf(of)), HAND_OVER_MS)))
			end(of, new Error("The new recording didn't arrive."));
	}

	const statusOf = (of: Session): Pick<ShootStatus, "phase"> =>
		of === session && status ? status : { phase: "stopped" };

	function end(of: Session, problem: unknown) {
		const isStopped = problem instanceof PlayStopped || problem instanceof RecordingEnded;
		if (!isStopped) console.error("Could not shoot the demo again:", problem);
		change(of, {
			progress: undefined,
			question: undefined,
			...(isStopped
				? { phase: "stopped" }
				: { phase: "failed", message: messageOf(problem) }),
		});
	}

	/** Builds the project for the new recording. */
	async function build(of: Session, videoPath: string): Promise<string> {
		const { project, name, projectPath: from } = of.last;
		const own = path.dirname(from);
		// The files of a script stay as they are.
		const canWrite =
			!of.script &&
			(await fs.access(own, fs.constants.W_OK).then(
				() => true,
				() => false,
			));
		const next = {
			name,
			directory: canWrite ? own : await parts.projectsDir(),
			videoPath,
			onProgress: (progress: number) => change(of, { progress }),
		};
		const { projectPath, report } = await (project === undefined
			? createFirstProject(next)
			: createNextTake({ project, ...next }));
		await parts
			.addToLibrary(projectPath)
			.catch((error) => console.warn("Could not add the new take to the library:", error));
		change(of, {
			phase: "done",
			progress: undefined,
			result: { projectPath, report },
		});
		return projectPath;
	}

	/** Records a web page in its own browser, without the desktop. */
	async function runWebPage(of: Session, url: string) {
		try {
			change(of, { phase: "playing", progress: undefined });
			const { texts = {} } = of.request;
			const plan = of.last.plan
				.map((step) => (texts[step.id] ? { ...step, text: texts[step.id] } : step))
				.filter(({ action, text }) => action !== "type" || text);
			const { script, last } = of;
			const beside = script ? undefined : last.videoPath;
			const { target } = last.file;
			const device = target?.kind === "web" ? target.device : undefined;
			const videoPath = await parts.recordWebPage(url, plan, beside, of.signal, device);
			of.signal.throwIfAborted();
			if (script?.isRehearsal) {
				for (const file of [videoPath, agentStepsPath(videoPath)])
					await fs.rm(file, { force: true });
				return change(of, { phase: "done" });
			}
			change(of, { phase: "saving", progress: 0 });
			await build(of, videoPath);
		} catch (error) {
			end(of, of.signal.aborted ? of.signal.reason : error);
		}
	}

	/** The part of the desktop that is recorded, or will be. */
	const area = (): TextBox | null => parts.recordedArea() ?? session?.area ?? null;

	/** Where a point of the desktop is in the recording, or null when it is outside. */
	function pointAt({ x, y }: ScreenPoint): AgentStepPoint | null {
		const place = area();
		if (!place) return null;
		const at = { cx: (x - place.x) / place.width, cy: (y - place.y) / place.height };
		return Object.values(at).every((share) => share >= 0 && share <= 1) ? at : null;
	}

	return {
		/** Desktop control is on. Returns what to call when it is turned off. */
		connect(connected: ShootConnection): () => void {
			connection = connected;
			return () => {
				if (connection !== connected) return;
				connection = null;
				if (status && !isOver(status))
					session?.abort.abort(new Error("Desktop control was turned off."));
			};
		},

		/** What a take needs before it can be shot again. Starts to read it, which takes a while. */
		async describe(projectPath: string): Promise<ShootPlan> {
			const last = await loadLastTake(projectPath);
			const { file, plan, name, videoPath } = last;
			if (!warm.has(videoPath)) {
				warm.add(videoPath);
				void warmUp(last).catch((error) => {
					warm.delete(videoPath);
					console.warn("Could not read the last take:", error);
				});
			}
			const { target } = file;
			const video = target ? undefined : await probeTake(videoPath);
			return {
				projectPath,
				name,
				count: placeInPlan(plan, plan.length - 1).count,
				privateTexts: privateTexts(plan),
				...(target ? { target } : {}),
				...(file.clicksOnly ? { clicksOnly: true } : {}),
				...(connection
					? { sources: await findSources(connection.desktop, target, video) }
					: {}),
			};
		},

		/** Begins. The rest shows in the status. */
		async start(
			request: ShootRequest,
			asks: ShootStatus["asks"],
			script?: ScriptSettings,
		): Promise<ShootStatus> {
			if (isStarting || (status && !isOver(status)))
				throw new Error("A demo is already being shot again.");
			if (parts.isRecording())
				throw new Error("Something is being recorded already. Stop that first.");
			isStarting = true;
			try {
				const before = session;
				// The recording of one that was stopped may still be on its way.
				if (before?.isRecorded) await waitFor(() => !before.isRecorded, 10_000);
				const last = script?.last ?? (await loadLastTake(request.projectPath));
				const { target } = last.file;
				const url = target?.kind === "web" ? target.url : undefined;
				const connected = connection;
				if (url === undefined && !connected)
					throw new Error(
						"Showrun needs desktop control to do this. Turn it on in Connect agents.",
					);
				const abort = new AbortController();
				let settle: Session["settle"] = () => undefined;
				const played = new Promise<boolean>((resolve) => {
					settle = resolve;
				});
				const of: Session = {
					last,
					...(script ? { script } : {}),
					request,
					abort,
					signal: abort.signal,
					isRecorded: false,
					played,
					settle,
				};
				session = of;
				status = {
					version: (status?.version ?? 0) + 1,
					phase: "reading",
					asks,
					projectPath: request.projectPath,
					name: last.name,
					...(url === undefined ? {} : { inBrowser: true }),
					progress: 0,
				};
				for (const listener of listeners) listener(status);
				if (url !== undefined) void runWebPage(of, url);
				else if (connected) void run(of, connected).catch((error) => end(of, error));
				return status;
			} finally {
				isStarting = false;
			}
		},

		/** Answers a question. False when it isn't open any more. */
		answer(id: number, answer: ShootAnswer): boolean {
			const open = session?.open;
			if (!open || open.question.id !== id) return false;
			if (!open.question.answers.includes(answer.do))
				throw new Error(
					`"${answer.do}" doesn't answer this. Possible: ${open.question.answers.join(", ")}.`,
				);
			if (session) change(session, { question: undefined });
			open.resolve(answer);
			return true;
		},

		pointAt,
		/** Where the mouse is in the recording now, or null when it is outside. */
		async pointer(): Promise<AgentStepPoint | null> {
			return connection && pointAt(await connection.desktop.cursor());
		},
		area,

		/** Ends it. What was recorded stays, and the old project opens again. */
		stop() {
			if (status && !isOver(status)) session?.abort.abort(new PlayStopped());
		},

		status: () => status,
		/** The person was told how it ended. */
		markSeen(version: number) {
			if (status?.version === version && isOver(status)) status = { ...status, seen: true };
		},
		onChange(listener: (status: ShootStatus) => void): () => void {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		/** Waits until there is a question, or it is over. */
		async settled(timeoutMs: number, signal?: AbortSignal): Promise<ShootStatus | null> {
			await waitFor(() => !status || isOver(status) || !!status.question, timeoutMs, signal);
			return status;
		},

		/** Whether it moves the mouse now, so that nobody else should. */
		isPlaying: () =>
			session?.isOnDesktop === true &&
			(status?.phase === "starting" || status?.phase === "playing") &&
			!status.question,
		isAsking: () => status?.question !== undefined,

		/** A recording began. Any that isn't this one's own ends what it waits for. */
		recordingBegan() {
			if (!session || status?.phase === "starting") return;
			session.isRecorded = false;
			if (status?.phase === "playing") session.abort.abort(new RecordingEnded());
		},

		/**
		 * The project to open for a finished recording: the new take, or the old
		 * project when it was stopped before the end. Null for any other recording,
		 * which opens by itself.
		 */
		async takeOver(videoPath: string | null, problem?: string): Promise<string | null> {
			const of = session;
			if (!of?.isRecorded) return null;
			const isWhole = await of.played;
			try {
				// A first take has no project to go back to.
				if (!isWhole) return problem || !of.last.project ? null : of.last.projectPath;
				if (problem || !videoPath)
					throw new Error(problem ?? "The new recording is missing.");
				return await build(of, videoPath);
			} catch (error) {
				// The recording opens as it is, so nothing is lost.
				end(of, error);
				return null;
			} finally {
				of.isRecorded = false;
			}
		},
	};
}

export type ShootAgain = ReturnType<typeof createShootAgain>;
