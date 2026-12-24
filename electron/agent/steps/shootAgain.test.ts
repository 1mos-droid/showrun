import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AgentStepsTarget, PlannedStep } from "../../../src/shared/agentSteps";
import { isOver, type ShootStatus } from "../../../src/shared/shootAgain";
import type { AgentDesktop } from "../electronDesktop";
import type { TextBox } from "../screenText";
import type { StepRecorder } from "../stepLog";
import { type Drawn, paint, readDrawn } from "./drawnScreen";
import type { LastTake, ReadTake } from "./lastTake";
import { edgesOf } from "./looks";
import type { PlayerOptions } from "./player";
import type { Seen } from "./screenNow";
import { createShootAgain, type ScriptSettings, type ShootParts } from "./shootAgain";

vi.mock("electron", () => ({ app: { getPath: () => "/tmp", getAppPath: () => "/tmp" } }));

const plan: PlannedStep[] = [
	{ id: "c", action: "chapter", note: "Create a project" },
	{ id: "a", action: "click", label: "New project", at: { cx: 0.8, cy: 0.1 } },
	{ id: "b", action: "type", secret: true, label: "Password" },
	{ id: "d", action: "wait", durationMs: 100 },
];
const oldProject = path.join(import.meta.dirname, "Demo.showrun");
const report = { notes: [], lengthMs: { before: 1000, after: 1000 } };
const theWindow = { address: "7", title: "Taskbook", appClass: "taskbook" };

const area = { x: 40, y: 60, width: 640, height: 400 };
const show = (drawn: Drawn): Seen => {
	const picture = paint(drawn);
	return {
		picture,
		edges: edgesOf(picture),
		area,
		read: async (part) => readDrawn(drawn, part),
	};
};
const [home, elsewhere] = ["New project", "Settings"].map((text) =>
	show({ labels: [{ text, x: 500, y: 20 }] }),
);

const monitor = {
	name: "one",
	...{ x: 0, y: 0, width: 1280, height: 800, imageScale: 1, focused: true },
};

function setUp({
	target = { kind: "window", title: "Taskbook", size: { width: 800, height: 600 } },
	play = async () => undefined,
	isThere = true,
	sourcePicker = "showrun",
}: {
	target?: AgentStepsTarget;
	/** What happens instead of playing the steps. */
	play?(options: PlayerOptions, world: { recording: boolean }): Promise<void>;
	/** Whether the app shows what the first step is on. */
	isThere?: boolean;
	/** The system hides the pointer from apps where it chooses what to record. */
	sourcePicker?: AgentDesktop["sourcePicker"];
} = {}) {
	const log: string[] = [];
	const world = {
		recording: false,
		paused: false,
		isBusy: true,
		isThere,
		windows: [theWindow],
		bounds: area as TextBox,
		pointer: { x: 0, y: 0 },
	};
	const desktop = {
		name: "Test",
		sourcePicker,
		monitors: async () => [monitor],
		monitor: async () => monitor,
		windows: async () =>
			world.windows.map((window) => ({
				...window,
				monitor: "",
				workspace: "",
				focused: false,
			})),
		windowBounds: async () => world.bounds,
		focusWindow: async (address: string) => void log.push(`focus ${address}`),
		resizeWindow: async (_address: string, { width, height }: TextBox) => {
			log.push(`resize ${width}x${height}`);
			world.bounds = { ...world.bounds, width, height };
		},
		moveTo: async ({ x, y }: TextBox) => void log.push(`move ${x},${y}`),
		cursor: async () => world.pointer,
	} as unknown as AgentDesktop;
	const last = {
		projectPath: oldProject,
		name: "Demo",
		project: { version: 2 },
		videoPath: "/videos/old.mp4",
		file: { version: 2, target, steps: [] },
		plan,
	} as LastTake;
	const read: ReadTake = {
		plan,
		size: { width: 800, height: 600 },
		videoSize: { width: 800, height: 600 },
		reactions: new Map(),
		pace: { before: new Map(), tailMs: 0 },
		start: { cx: 0.5, cy: 0.5 },
		look: async () => ({
			steps: new Map([
				["a", { target: { label: "New project", looks: [] }, screen: {} as never }],
			]),
			labels: async () => [],
		}),
		picture: async (step) => `data:${step?.id ?? "start"}`,
	};
	const parts: ShootParts = {
		steps: {} as StepRecorder,
		isRecording: () => world.recording,
		isPaused: () => world.paused,
		recordedArea: () => (world.recording ? world.bounds : null),
		bar: {
			open: async () => void log.push("bar"),
			close: () => void log.push("back to the editor"),
			isBusy: async () => world.isBusy,
			pause: async () => void log.push("pause"),
			resume: async () => void log.push("resume"),
		},
		recordWebPage: async (url, steps) => {
			log.push(`${url} ${steps.map(({ id, text = "" }) => id + text).join(" ")}`);
			return "/videos/web.mp4";
		},
		projectsDir: async () => "/projects",
		addToLibrary: async (file) => void log.push(`library ${file}`),
		work: {
			patienceMs: 0,
			loadLastTake: async () => last,
			warmUp: async () => undefined,
			readLastTake: async (_last, onProgress) => {
				onProgress(1);
				return read;
			},
			lookAtScreen: async () => (world.isThere ? home : elsewhere),
			playSteps: async (options) => {
				log.push("play");
				await play(options, world);
				log.push("played");
			},
			createNextTake: async ({ directory, videoPath }) => {
				log.push(`build ${videoPath}`);
				return { projectPath: path.join(directory, "Demo (take 2).showrun"), report };
			},
			createFirstProject: async ({ directory, name }) => ({
				projectPath: path.join(directory, `first ${name}.showrun`),
				report,
			}),
			probeTake: async () => ({
				ffmpeg: "",
				durationMs: 1000,
				hasAudio: false,
				width: 1280,
				height: 800,
			}),
		},
	};
	const shoot = createShootAgain(parts);
	const control = {
		start: vi.fn(async (_choice: unknown, _options: unknown, _signal?: AbortSignal) => {
			log.push("record");
			world.recording = true;
			shoot.recordingBegan();
			return "";
		}),
		stop: vi.fn(async () => {
			log.push("stop");
			world.recording = false;
			return true;
		}),
		isStarting: () => false,
	};
	const disconnect = shoot.connect({ desktop, control });
	const phases: string[] = [];
	shoot.onChange(({ phase }) => {
		if (phases[phases.length - 1] !== phase) phases.push(phase);
	});
	const until = (is: (status: ShootStatus) => boolean) =>
		vi.waitFor(() => {
			const status = shoot.status();
			if (!status || !is(status)) throw new Error(`Still ${JSON.stringify(status)}`);
			return status;
		}, 5000);
	const start = (request = {}) => shoot.start({ projectPath: oldProject, ...request }, "person");
	return { shoot, world, log, control, phases, until, start, last, disconnect };
}

/** Plays until it is ended. */
const forever = ({ signal }: PlayerOptions) =>
	new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));

beforeAll(() => {
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterAll(() => vi.restoreAllMocks());

describe.concurrent("shooting a demo again", () => {
	it("records while it plays the steps, and opens the new project", async () => {
		const texts: unknown[] = [];
		const { shoot, log, control, phases, until, start } = setUp({
			play: async (options) => {
				texts.push(options.texts?.get("b"), options.window, options.size);
				options.onStep?.(plan[1], 1);
			},
		});
		await start({ texts: { b: "hunter2" } });
		await until(({ phase }) => phase === "saving");
		const next = await shoot.takeOver("/videos/new.mp4");
		expect(next).toBe(path.join(import.meta.dirname, "Demo (take 2).showrun"));
		expect(shoot.status()).toMatchObject({
			phase: "done",
			name: "Demo",
			result: { projectPath: next, report },
		});
		expect(phases).toEqual(["reading", "starting", "playing", "saving", "done"]);
		expect(log).toEqual([
			"bar",
			"focus 7",
			"resize 800x600",
			"move 440,360",
			"record",
			"play",
			"played",
			"stop",
			"build /videos/new.mp4",
			`library ${next}`,
		]);
		expect(control.start.mock.calls[0].slice(0, 2)).toEqual([
			{ window: "7" },
			{ withoutPerson: true },
		]);
		expect(texts).toEqual(["hunter2", "7", { width: 800, height: 600 }]);
		// The next recording is someone's own.
		shoot.recordingBegan();
		expect(await shoot.takeOver("/videos/mine.mp4")).toBeNull();
		expect(shoot.status()?.phase).toBe("done");
	});

	it("asks before it records when the app isn't where the demo starts", async () => {
		const { shoot, world, log, until, start } = setUp({ isThere: false });
		await start();
		const { question } = await until((status) => !!status.question?.picture);
		expect(question).toMatchObject({
			kind: "start",
			step: { id: "a" },
			picture: { url: "data:start", at: { cx: 0.8, cy: 0.1 } },
			answers: ["again", "label", "point", "same place", "skip", "stop"],
		});
		expect(log).not.toContain("record");
		world.isThere = true;
		expect(shoot.answer(question?.id ?? 0, { do: "again" })).toBe(true);
		await until(({ phase }) => phase === "saving");
		expect(log).toContain("record");
		// The question is closed.
		expect(shoot.answer(question?.id ?? 0, { do: "stop" })).toBe(false);
		expect(shoot.status()?.question).toBeUndefined();
	});

	it("passes on what was said about the first button before the recording", async () => {
		const played: PlayerOptions[] = [];
		const play = async (options: PlayerOptions) => void played.push(options);
		const renamed = setUp({ isThere: false, play });
		await renamed.start();
		const first = await renamed.until((status) => !!status.question);
		renamed.shoot.answer(first.question?.id ?? 0, { do: "label", label: "Settings" });
		await renamed.until(({ phase }) => phase === "saving");
		expect(played[0].renamed).toEqual(new Map([["New project", "Settings"]]));
		expect(played[0].plan[1].label).toBe("Settings");
		expect(played[0].old.steps.get("a")?.target?.label).toBe("Settings");

		const moved = setUp({ isThere: false, play });
		await moved.start();
		const { question } = await moved.until((status) => !!status.question);
		// Nothing is being recorded yet, but it is known what will be.
		expect(moved.shoot.pointAt({ x: 440, y: 360 })).toEqual({ cx: 0.5, cy: 0.5 });
		moved.shoot.answer(question?.id ?? 0, {
			do: "point",
			at: { cx: 530 / 640, cy: 27 / 400 },
		});
		await moved.until(({ phase }) => phase === "saving");
		expect(played[1].plan[1].label).toBe("Settings");
		expect(played[1].old.steps.get("a")?.target?.looks).toHaveLength(1);
	});

	it("goes back to the editor when it is stopped before anything was recorded", async () => {
		const { shoot, log, until, start } = setUp({ isThere: false });
		await start();
		const { question } = await until((status) => !!status.question);
		shoot.answer(question?.id ?? 0, { do: "stop" });
		await until(({ phase }) => phase === "stopped");
		expect(log).not.toContain("record");
		expect(log[log.length - 1]).toBe("back to the editor");
		expect(await shoot.takeOver("/videos/mine.mp4")).toBeNull();
	});

	it("passes questions of the player on, and its pauses", async () => {
		const answers: unknown[] = [];
		const { shoot, log, until, start } = setUp({
			play: async (options) => {
				await options.pause();
				answers.push(
					await options.ask({ kind: "missing", maybe: "Add", step: plan[1], index: 1 }),
				);
				await options.resume();
				await options.ask({
					kind: "missing",
					step: { id: "x", action: "click" },
					index: 2,
				});
			},
		});
		await start();
		const first = await until((status) => !!status.question?.picture);
		expect(first.question).toMatchObject({
			maybe: "Add",
			picture: { url: "data:a" },
			answers: ["again", "same place", "label", "point", "skip", "stop"],
		});
		expect(shoot.isAsking()).toBe(true);
		expect(shoot.isPlaying()).toBe(false);
		shoot.answer(first.question?.id ?? 0, { do: "label", label: "Add" });
		const second = await until(
			({ question }) => !!question && question.id !== first.question?.id,
		);
		expect(answers).toEqual([{ do: "label", label: "Add" }]);
		expect(second.question?.answers).not.toContain("same place");
		expect(log.slice(log.indexOf("play"))).toEqual(["play", "pause", "resume"]);
		shoot.stop();
		await until(isOver);
	});

	it("opens the old project again when it is stopped on the way", async () => {
		const { shoot, log, until, start } = setUp({ play: forever });
		await start();
		await until(({ phase }) => phase === "playing");
		expect(shoot.isPlaying()).toBe(true);
		shoot.stop();
		const [status, next] = await Promise.all([
			until(isOver),
			shoot.takeOver("/videos/part.mp4"),
		]);
		expect(status.phase).toBe("stopped");
		expect(next).toBe(oldProject);
		expect(log).toContain("stop");
		expect(log.join()).not.toContain("build");
	});

	it("knows a recording that someone ends early from one that was done", async () => {
		const early = setUp({ play: forever });
		await early.start();
		await early.until(({ phase }) => phase === "playing");
		early.world.recording = false;
		expect(await early.shoot.takeOver("/videos/part.mp4")).toBe(oldProject);
		expect(early.shoot.status()?.phase).toBe("stopped");

		const done = setUp({
			play: async (options) => {
				options.onDone?.();
				await forever(options);
			},
		});
		await done.start();
		await done.until(({ phase }) => phase === "playing");
		done.world.recording = false;
		expect(await done.shoot.takeOver("/videos/new.mp4")).toMatch(/take 2/);
	});

	it("says what went wrong, and loses nothing", async () => {
		const broken = setUp({
			play: async () => {
				throw new Error("No screen");
			},
		});
		await broken.start();
		expect(await broken.until(isOver)).toMatchObject({ phase: "failed", message: "No screen" });
		expect(await broken.shoot.takeOver("/videos/part.mp4")).toBe(oldProject);

		// The recording opens as it is when no project can be built for it.
		const { shoot, until, start } = setUp();
		await start();
		await until(({ phase }) => phase === "saving");
		expect(await shoot.takeOver("/videos/new.mp4", "Disk full")).toBeNull();
		expect(shoot.status()).toMatchObject({ phase: "failed", message: "Disk full" });
	});

	it("ends when the countdown is called off", async () => {
		const { control, world, log, until, start } = setUp();
		control.start.mockImplementation(
			(_choice, _options, signal) =>
				new Promise((_, reject) => {
					setTimeout(() => {
						world.isBusy = false;
					}, 600);
					signal?.addEventListener("abort", () => reject(new Error("It did not start")));
				}),
		);
		await start();
		await until(isOver).then(({ phase }) => expect(phase).toBe("stopped"));
		expect(log[log.length - 1]).toBe("back to the editor");
	});

	it("ends a recording that began although it was called off", async () => {
		const { shoot, control, world, log, until, start } = setUp();
		control.start.mockImplementation(
			(_choice, _options, signal) =>
				new Promise((_, reject) => {
					signal?.addEventListener("abort", () => {
						setTimeout(() => {
							world.recording = true;
							shoot.recordingBegan();
						}, 300);
						reject(new Error("It did not start"));
					});
				}),
		);
		await start();
		await until(({ phase }) => phase === "starting");
		await vi.waitFor(() => expect(control.start).toHaveBeenCalled());
		shoot.stop();
		await until(isOver).then(({ phase }) => expect(phase).toBe("stopped"));
		expect(log[log.length - 1]).toBe("stop");
		expect(await shoot.takeOver("/videos/part.mp4")).toBe(oldProject);
	});

	it("knows where a point of the desktop is in the recording", async () => {
		const { shoot, until, start } = setUp({ play: forever });
		expect(shoot.pointAt({ x: 440, y: 360 })).toBeNull();
		await start();
		await until(({ phase }) => phase === "playing");
		expect(shoot.pointAt({ x: 440, y: 360 })).toEqual({ cx: 0.5, cy: 0.5 });
		expect(shoot.pointAt({ x: 10, y: 360 })).toBeNull();
		shoot.stop();
		const { version } = await until(isOver);
		// The person is told once how it ended.
		shoot.markSeen(version - 1);
		expect(shoot.status()?.seen).toBeUndefined();
		shoot.markSeen(version);
		expect(shoot.status()?.seen).toBe(true);
	});

	it("knows where someone points, unless the system hides the pointer", async () => {
		const play = (options: PlayerOptions) =>
			options.ask({ kind: "missing", step: plan[1], index: 1 }).then(() => undefined);
		const { shoot, world, start, until } = setUp({ play });
		await start();
		const { question } = await until(({ question }) => question !== undefined);
		expect(question?.answers).toContain("point");
		expect(await shoot.pointer()).toBeNull();
		// The middle of the window that is recorded.
		world.pointer = {
			x: world.bounds.x + world.bounds.width / 2,
			y: world.bounds.y + world.bounds.height / 2,
		};
		expect(await shoot.pointer()).toEqual({ cx: 0.5, cy: 0.5 });
		shoot.stop();

		const target = { kind: "screen", name: "one" } as const;
		const hidden = setUp({ play, target, sourcePicker: "system" });
		await hidden.start();
		const { question: other } = await hidden.until(({ question }) => question !== undefined);
		expect(other?.answers).not.toContain("point");
		hidden.shoot.stop();
	});

	it("asks for a window that isn't open", async () => {
		const { shoot, world, until, start } = setUp();
		world.windows = [];
		await start();
		const { question } = await until((status) => !!status.question);
		expect(question).toMatchObject({
			kind: "window",
			window: "Taskbook",
			answers: ["again", "stop"],
		});
		expect(() => shoot.answer(question?.id ?? 0, { do: "skip" })).toThrow("doesn't answer");
		world.windows = [theWindow];
		shoot.answer(question?.id ?? 0, { do: "again" });
		await until(({ phase }) => phase === "saving");
	});

	it("does one at a time, and only when it can", async () => {
		const { shoot, world, until, start, disconnect } = setUp({ play: forever });
		world.recording = true;
		await expect(start()).rejects.toThrow("recorded already");
		world.recording = false;
		await start();
		await expect(start()).rejects.toThrow("already being shot again");
		await until(({ phase }) => phase === "playing");
		disconnect();
		expect(await until(isOver)).toMatchObject({
			phase: "failed",
			message: "Desktop control was turned off.",
		});
		await shoot.takeOver("/videos/part.mp4");
		await expect(start()).rejects.toThrow("needs desktop control");
	});

	it("records a web page without the desktop", async () => {
		const { shoot, log, until, start, disconnect } = setUp({
			target: { kind: "web", url: "http://localhost:3000" },
		});
		disconnect();
		await start({ texts: { b: "hunter2" } });
		expect(shoot.isPlaying()).toBe(false);
		expect(await until(isOver)).toMatchObject({ phase: "done" });
		expect(log).toEqual([
			"http://localhost:3000 c a bhunter2 d",
			"build /videos/web.mp4",
			expect.stringMatching(/^library/),
		]);
		expect(await shoot.takeOver("/videos/mine.mp4")).toBeNull();
		// Without its text, the step is left out.
		await start();
		await until(isOver);
		expect(log).toContain("http://localhost:3000 c a d");
	});

	it("says what it needs before it starts", async () => {
		const { shoot, disconnect, last } = setUp();
		expect(await shoot.describe(oldProject)).toEqual({
			projectPath: oldProject,
			name: "Demo",
			count: 3,
			privateTexts: [{ id: "b", index: 2, field: "Password" }],
			target: last.file.target,
			sources: {
				screens: [{ name: "one", focused: true }],
				windows: [{ address: "7", title: "Taskbook", app: "taskbook" }],
				match: { window: "7" },
			},
		});
		disconnect();
		expect((await shoot.describe(oldProject)).sources).toBeUndefined();
	});
});

const nobody = (setup: ReturnType<typeof setUp>, script: Partial<ScriptSettings> = {}) =>
	setup.shoot.start({ projectPath: oldProject }, "nobody", { last: setup.last, ...script });

describe.concurrent("shooting a script", () => {
	it("says which step can't be done when nobody is there to answer", async () => {
		const problems: unknown[] = [];
		const setup = setUp({
			play: async ({ ask }) =>
				void (await ask({ kind: "missing", maybe: "Add", step: plan[1], index: 1 })),
		});
		await nobody(setup, { onProblem: async ({ kind }) => void problems.push(kind) });
		const { message, question } = await setup.until(({ phase }) => phase === "failed");
		expect(message).toBe(
			"Step 1 of 3: Click “New project”\n“New project” isn't on the screen. Is it called “Add” now?",
		);
		expect(question).toBeUndefined();
		expect(problems).toEqual(["missing"]);
		expect(setup.log).toContain("stop");
	});

	it("waits for an app that is still starting", async () => {
		const setup = setUp({ isThere: false });
		setup.world.windows = [];
		await nobody(setup, { patience: { startMs: 4000, stepMs: 1000 } });
		setTimeout(() => {
			setup.world.windows = [theWindow];
		}, 300);
		setTimeout(() => {
			setup.world.isThere = true;
		}, 900);
		await setup.until(({ phase }) => phase === "saving");
		expect(setup.log).toContain("record");
	});

	it("only plays a rehearsal", async () => {
		const setup = setUp();
		await nobody(setup, { isRehearsal: true });
		await setup.until(({ phase }) => phase === "done");
		expect(setup.log).toEqual(["focus 7", "resize 800x600", "move 440,360", "play", "played"]);
		expect(setup.shoot.status()).not.toHaveProperty("result");
	});

	it("builds the project of a first take, away from the script", async () => {
		const setup = setUp();
		const { project: _, videoPath: __, ...last } = setup.last;
		await nobody(setup, { last });
		await setup.until(({ phase }) => phase === "saving");
		const next = await setup.shoot.takeOver("/videos/new.mp4");
		expect(next).toBe(path.join("/projects", "first Demo.showrun"));
	});

	it("opens nothing else when a first take was ended early", async () => {
		const setup = setUp({ play: forever });
		const { project: _, videoPath: __, ...last } = setup.last;
		await nobody(setup, { last });
		await setup.until(({ phase }) => phase === "playing");
		setup.shoot.stop();
		await setup.until(isOver);
		expect(await setup.shoot.takeOver("/videos/new.mp4")).toBeNull();
	});
});
