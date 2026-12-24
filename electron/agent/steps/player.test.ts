import { describe, expect, it, vi } from "vitest";
import { paceOf } from "../../../src/components/video-editor/reshoot/pace";
import { type PlannedStep, planNextTake } from "../../../src/shared/agentSteps";
import type { ShootAnswer } from "../../../src/shared/shootAgain";
import type { ScreenPoint } from "../../ipc/cursor/linuxWaylandPointer";
import { GLIDE_FRAME_MS, glidePath } from "../handPace";
import type { TextBox } from "../screenText";
import { createStepLog, type StepRecorder } from "../stepLog";
import { boxOf, type Drawn, ICON, paint, readDrawn } from "./drawnScreen";
import { edgesOf } from "./looks";
import { readOldTake } from "./oldTake";
import { type PlayQuestion, PlayStopped, PlayUnanswered, playSteps } from "./player";
import type { Seen } from "./screenNow";
import type { GrayPicture } from "./videoPictures";

const AREA = { x: 100, y: 50, width: 640, height: 400 };

type Rule = { view: string; afterMs?: number };
type AppDesign = {
	views: Record<string, Drawn>;
	/** What a click, or a key, does in a view: "main/New project" opens "dialog". */
	rules: Record<string, Rule>;
	/** A menu that closes when the app loses the keyboard goes back to this view. */
	closes?: Record<string, string>;
};

/** An app on a desktop with its own clock, so that a test takes no time. */
function openApp({ views, rules, closes = {} }: AppDesign) {
	let nowMs = 0;
	let view = "main";
	let typed = "";
	let cursor: ScreenPoint = { x: 103, y: 53 };
	let due: { ms: number; view: string }[] = [];
	const history: { ms: number; drawn: Drawn }[] = [];
	const painted = new Map<GrayPicture, Drawn>();
	const log: string[] = [];

	const drawn = (): Drawn => {
		const { labels = [], ...others } = views[view];
		const text = typed && view === "dialog" ? [{ text: typed, x: 220, y: 180 }] : [];
		return { ...others, labels: [...labels, ...text] };
	};
	const show = () => history.push({ ms: nowMs, drawn: drawn() });
	const clock = {
		now: () => nowMs,
		wait: async (ms: number) => {
			const until = nowMs + Math.max(0, ms);
			for (const next of due.filter((change) => change.ms <= until)) {
				nowMs = Math.max(nowMs, next.ms);
				view = next.view;
				show();
			}
			due = due.filter((change) => change.ms > until);
			nowMs = until;
		},
	};
	const under = ({ x, y }: ScreenPoint) => {
		const at = { x: x - AREA.x, y: y - AREA.y };
		const isIn = (box: TextBox) =>
			at.x >= box.x - 8 &&
			at.y >= box.y - 8 &&
			at.x <= box.x + box.width + 8 &&
			at.y <= box.y + box.height + 8;
		const { labels = [], icons = [] } = views[view];
		return (
			labels.find((label) => isIn(boxOf(label)))?.text ??
			icons.find((icon) => isIn({ ...icon, width: ICON, height: ICON }))?.name ??
			"nothing"
		);
	};
	const react = (what: string) => {
		const rule = rules[`${view}/${what}`];
		if (rule) due.push({ ms: nowMs + (rule.afterMs ?? 100), view: rule.view });
	};
	const desktop = {
		cursor: async () => ({ ...cursor }),
		moveTo: async (to: ScreenPoint) => {
			await clock.wait(glidePath(cursor, to).length * GLIDE_FRAME_MS);
			cursor = to;
		},
		click: async (_button: string, count: number) => {
			await clock.wait(40);
			const what = under(cursor);
			log.push(`click ${what}${count > 1 ? ` ×${count}` : ""}`);
			react(what);
		},
		drag: async (from: ScreenPoint, to: ScreenPoint) => {
			await desktop.moveTo(from);
			await desktop.moveTo(to);
			log.push(`drag ${under(from)} to ${under(to)}`);
		},
		scroll: async (dx: number, dy: number) => void log.push(`scroll ${dx} ${dy}`),
		typeText: async (text: string) => {
			await clock.wait(text.length * 30);
			log.push(`type ${text} in ${view}`);
			typed += text;
			show();
		},
		pressKeys: async (keys: string) => {
			log.push(`press ${keys} in ${view}`);
			react(keys);
		},
		focusWindow: async (address: string) => void log.push(`focus ${address}`),
		windows: async () => [
			{
				address: "7",
				title: "Taskbook",
				appClass: "",
				monitor: "",
				workspace: "",
				focused: true,
			},
		],
	};
	show();
	return {
		desktop,
		clock,
		log,
		look: vi.fn(async (): Promise<Seen> => {
			await clock.wait(60);
			const now = drawn();
			const picture = paint(now);
			return {
				picture,
				edges: edgesOf(picture),
				area: AREA,
				read: async (part) => readDrawn(now, part),
			};
		}),
		/** Someone clicks in another window. */
		loseKeyboard() {
			if (closes[view]) view = closes[view];
			show();
		},
		moveMouse(by: number) {
			cursor = { x: cursor.x + by, y: cursor.y };
		},
		async *pictures(timesMs: number[]) {
			for (const ms of timesMs) {
				const shown = [...history].reverse().find((entry) => entry.ms <= ms) ?? history[0];
				const picture = paint(shown.drawn);
				painted.set(picture, shown.drawn);
				yield picture;
			}
		},
		read: async (picture: GrayPicture) => readDrawn(painted.get(picture) ?? {}),
	};
}

type App = ReturnType<typeof openApp>;

const stepLogOf = (app: App) => {
	const log = createStepLog({ elapsedMs: app.clock.now, area: () => AREA });
	log.begin();
	return log;
};

const middleOf = (design: AppDesign, view: string, what: string) => {
	const { labels = [], icons = [] } = design.views[view];
	const label = labels.find(({ text }) => text === what);
	const icon = icons.find(({ name }) => name === what);
	const box = label ? boxOf(label) : icon ? { ...icon, width: ICON, height: ICON } : null;
	if (!box) throw new Error(`No ${what}`);
	return { box, at: { x: box.x + box.width / 2, y: box.y + box.height / 2 } };
};

/** Records the first take the way an agent does. */
async function firstTake(
	design: AppDesign,
	perform: (tools: {
		app: App;
		steps: StepRecorder;
		click(view: string, what: string, near?: string): Promise<void>;
	}) => Promise<void>,
) {
	const app = openApp(design);
	const steps = stepLogOf(app);
	const click = async (view: string, what: string, near?: string) => {
		await app.clock.wait(900);
		await steps.record("click", undefined, async (draft) => {
			const { box, at } = middleOf(design, view, what);
			const isLabel = design.views[view].labels?.some(({ text }) => text === what);
			const onDesktop = <T extends ScreenPoint>(thing: T) => ({
				...thing,
				x: thing.x + AREA.x,
				y: thing.y + AREA.y,
			});
			draft.at = onDesktop(at);
			if (isLabel) Object.assign(draft, { label: what, box: onDesktop(box) });
			if (near) {
				const beside = middleOf(design, view, near).box;
				draft.near = { text: near, box: onDesktop(beside) };
			}
			await app.desktop.moveTo(draft.at);
			await app.desktop.click("left", 1);
		});
	};
	await perform({ app, steps, click });
	await app.clock.wait(1000);
	const file = steps.current();
	return { app, steps: file.steps, durationMs: app.clock.now() };
}

/** Shoots a take again in another version of the app. */
async function shootAgain(
	take: Awaited<ReturnType<typeof firstTake>>,
	design: AppDesign,
	{
		answers = [],
		change = (plan) => plan,
		...options
	}: {
		answers?: (ShootAnswer | ((app: App) => ShootAnswer))[];
		change?(plan: PlannedStep[]): PlannedStep[];
		newLabels?: boolean;
		isScript?: boolean;
		texts?: ReadonlyMap<string, string>;
		onStep?(step: PlannedStep, index: number, app: App): void;
	} = {},
) {
	const app = openApp(design);
	const log = stepLogOf(app);
	const plan = change(planNextTake({ version: 2, steps: take.steps }));
	const questions: PlayQuestion[] = [];
	const recording: string[] = [];
	const size = { width: AREA.width, height: AREA.height };
	const { pictures, read } = take.app;
	const playing = playSteps({
		...options,
		plan,
		old: await readOldTake(take, plan, { pictures, read, size }),
		size,
		pace: paceOf(take, plan),
		desktop: app.desktop,
		look: app.look,
		window: "7",
		steps: log,
		pause: async () => void recording.push("pause"),
		resume: async () => void recording.push("resume"),
		ask: async (question) => {
			questions.push(question);
			const answer = answers.shift();
			if (!answer) throw new Error(`Unexpected question: ${JSON.stringify(question)}`);
			return typeof answer === "function" ? answer(app) : answer;
		},
		onStep: (step, index) => options.onStep?.(step, index, app),
		signal: new AbortController().signal,
		clock: app.clock,
	});
	const error = await playing.then(
		() => undefined,
		(problem: unknown) => problem,
	);
	return { app, steps: log.current().steps, questions, recording, error, plan };
}

const rows = ["Website launch", "Quarterly report", "Mobile app"];
const main: Drawn = {
	labels: [
		{ text: "Projects", x: 20, y: 20 },
		{ text: "File", x: 150, y: 20 },
		{ text: "New project", x: 500, y: 20 },
		...rows.map((text, index) => ({ text, x: 40, y: 80 + index * 50 })),
	],
	icons: rows.map((_, index) => ({ name: "bin", x: 560, y: 78 + index * 50 })),
};
const dialogLabels = [
	{ text: "Create a new project", x: 220, y: 100 },
	{ text: "Its name is shown to everyone", x: 200, y: 130 },
	{ text: "Name", x: 160, y: 180 },
	{ text: "Everyone in the team can see it", x: 180, y: 220 },
	{ text: "Cancel", x: 240, y: 270 },
	{ text: "Create", x: 360, y: 270 },
];
const taskbook: AppDesign = {
	views: {
		main,
		dialog: { labels: dialogLabels },
		created: { ...main, labels: [...(main.labels ?? []), { text: "Website", x: 40, y: 300 }] },
	},
	rules: {
		"main/New project": { view: "dialog" },
		"dialog/Create": { view: "created" },
	},
};

const createProject = (design = taskbook) =>
	firstTake(design, async ({ app, steps, click }) => {
		steps.chapter("Create a project");
		await click("main", "New project");
		await app.clock.wait(700);
		await steps.record("type", undefined, async (draft) => {
			draft.text = "Website";
			await app.desktop.typeText("Website");
		});
		await click("dialog", "Create");
	});

describe("playing a demo again", () => {
	it("does the same at the same pace when nothing changed", async () => {
		const take = await createProject();
		const again = await shootAgain(take, taskbook);
		expect(again.error).toBeUndefined();
		expect(again.questions).toEqual([]);
		expect(again.app.log).toEqual(take.app.log);
		expect(
			again.steps.map(({ id, action, label, text }) => ({ id, action, label, text })),
		).toEqual(take.steps.map(({ id, action, label, text }) => ({ id, action, label, text })));
		for (const [index, { startMs, endMs }] of again.steps.entries()) {
			expect(Math.abs(startMs - take.steps[index].startMs)).toBeLessThan(100);
			expect(Math.abs(endMs - take.steps[index].endMs)).toBeLessThan(100);
		}
		expect(again.recording).toEqual([]);
	});

	it("follows a button that moved, in a dark theme", async () => {
		const views = {
			...taskbook.views,
			main: {
				...main,
				dark: true,
				labels: [
					...(main.labels ?? []).filter(({ text }) => text !== "New project"),
					{ text: "New project", x: 20, y: 360 },
				],
			},
			dialog: { ...taskbook.views.dialog, dark: true },
		};
		const take = await createProject();
		const again = await shootAgain(take, { ...taskbook, views });
		expect(again.error).toBeUndefined();
		expect(again.questions).toEqual([]);
		expect(again.app.log).toEqual(take.app.log);
		const click = again.steps.find(({ label }) => label === "New project");
		expect(click?.at?.cy).toBeGreaterThan(0.85);
	});

	it("waits for a slower app instead of typing into nothing", async () => {
		const take = await createProject();
		const again = await shootAgain(take, {
			...taskbook,
			rules: { ...taskbook.rules, "main/New project": { view: "dialog", afterMs: 6000 } },
		});
		expect(again.questions).toEqual([]);
		expect(again.app.log).toEqual(take.app.log);
	});

	describe("pointing at something with a name", () => {
		const pointAtCancel = () =>
			firstTake(taskbook, async ({ app, steps, click }) => {
				await click("main", "New project");
				await app.clock.wait(700);
				await steps.record("move", undefined, async (draft) => {
					const { box, at } = middleOf(taskbook, "dialog", "Cancel");
					draft.at = { x: at.x + AREA.x, y: at.y + AREA.y };
					draft.label = "Cancel";
					draft.box = { ...box, x: box.x + AREA.x, y: box.y + AREA.y };
					await app.desktop.moveTo(draft.at);
				});
			});

		it("waits for it like a click does", async () => {
			const again = await shootAgain(await pointAtCancel(), {
				...taskbook,
				rules: { "main/New project": { view: "dialog", afterMs: 6000 } },
			});
			expect(again.questions).toEqual([]);
			const [click, move] = again.steps;
			expect(move.startMs - click.endMs).toBeGreaterThan(5900);
		});

		const renamed: AppDesign = {
			...taskbook,
			views: {
				...taskbook.views,
				dialog: {
					labels: dialogLabels.map((label) =>
						label.text === "Cancel" ? { ...label, text: "Back" } : label,
					),
				},
			},
		};

		it("takes its old place in the end, which does no harm", async () => {
			const again = await shootAgain(await pointAtCancel(), renamed);
			expect(again.questions).toEqual([]);
			expect(again.error).toBeUndefined();
			expect(again.steps[1]).toMatchObject({ action: "move" });
		});

		it("asks in a script, where someone wrote the name down", async () => {
			const again = await shootAgain(await pointAtCancel(), renamed, {
				isScript: true,
				answers: [{ do: "stop" }],
			});
			expect(again.questions).toMatchObject([{ kind: "missing" }]);
		});
	});

	it("asks when nothing happens after a click", async () => {
		const take = await createProject();
		const { rules, views } = taskbook;
		const broken = { views, rules: { ...rules, "main/New project": { view: "main" } } };
		const again = await shootAgain(take, broken, { answers: [{ do: "stop" }] });
		expect(again.questions).toMatchObject([{ kind: "nothing happened", index: 2 }]);
		expect(again.error).toBeInstanceOf(PlayStopped);
		expect(again.app.log).toEqual(["click New project"]);
	});

	it("ends at a question that nobody answers", async () => {
		const take = await createProject();
		const broken = { ...taskbook, rules: { "main/New project": { view: "main" } } };
		const nobody = () => {
			throw new PlayUnanswered("Nobody is here.");
		};
		const again = await shootAgain(take, broken, { answers: [nobody, nobody] });
		expect(again.questions).toHaveLength(1);
		expect(again.error).toBeInstanceOf(PlayUnanswered);
	});

	describe("when a button has another name", () => {
		const renamed: AppDesign = {
			views: {
				...taskbook.views,
				main: {
					...main,
					labels: main.labels?.map((label) =>
						label.text === "New project" ? { ...label, text: "Add project" } : label,
					),
				},
			},
			rules: { ...taskbook.rules, "main/Add project": { view: "dialog" } },
		};

		it("asks, says what is there now, and takes the answer over", async () => {
			const take = await createProject();
			for (const answer of [
				{ do: "same place" },
				{ do: "label", label: "Add project" },
				{ do: "point", at: { cx: 0.85, cy: 0.07 } },
			] satisfies ShootAnswer[]) {
				const again = await shootAgain(take, renamed, { answers: [answer] });
				expect(again.questions).toMatchObject([{ kind: "missing", maybe: "Add project" }]);
				expect(again.error).toBeUndefined();
				expect(again.app.log.filter((line) => !line.startsWith("focus"))).toEqual([
					"click Add project",
					...take.app.log.slice(1),
				]);
				expect(again.steps[1]).toMatchObject({
					id: take.steps[1].id,
					label: "Add project",
				});
				expect(again.recording).toEqual(["pause", "resume"]);
			}
		});

		it("asks only once for a button that is used again", async () => {
			const twice = (text: string, x: number): AppDesign => {
				const moved = main.labels?.map((label) =>
					label.text === "New project" ? { ...label, text, x } : label,
				);
				const { dialog } = taskbook.views;
				const again = { ...main, labels: moved };
				return {
					views: {
						main: {
							...main,
							labels: moved?.map((l) => (l.text === text ? { ...l, x: 500 } : l)),
						},
						dialog,
						again,
						second: dialog,
					},
					rules: {
						[`main/${text}`]: { view: "dialog" },
						"dialog/Cancel": { view: "again" },
						[`again/${text}`]: { view: "second" },
					},
				};
			};
			const design = twice("New project", 500);
			const take = await firstTake(design, async ({ click }) => {
				await click("main", "New project");
				await click("dialog", "Cancel");
				await click("again", "New project");
			});
			const now = twice("Add project", 320);
			for (const answer of [
				{ do: "same place" },
				{ do: "label", label: "Add project" },
			] satisfies ShootAnswer[]) {
				const again = await shootAgain(take, now, { answers: [answer] });
				expect(again.error).toBeUndefined();
				expect(again.questions).toHaveLength(1);
				expect(again.app.log.filter((line) => line.startsWith("click"))).toEqual([
					"click Add project",
					"click Cancel",
					"click Add project",
				]);
			}
		});

		it("doesn't ask when the app has another language now", async () => {
			const take = await createProject();
			const again = await shootAgain(take, renamed, { newLabels: true });
			expect(again.questions).toEqual([]);
			expect(again.steps[1]).toMatchObject({ label: "Add project" });
		});

		it("leaves a step out when told to", async () => {
			const take = await createProject();
			const again = await shootAgain(take, renamed, {
				answers: [{ do: "skip" }, { do: "skip" }, { do: "skip" }],
			});
			expect(again.app.log.filter((line) => line.startsWith("click"))).toEqual([]);
			expect(again.steps.map(({ id }) => id)).not.toContain(take.steps[1].id);
		});
	});

	it("opens a menu again that closed when someone answered", async () => {
		const menu = (item: string): AppDesign => ({
			views: {
				main,
				menu: {
					...main,
					labels: [
						...(main.labels ?? []),
						{ text: item, x: 150, y: 50 },
						{ text: "Print", x: 150, y: 76 },
					],
				},
				exported: { labels: [{ text: "Your file is ready", x: 200, y: 200 }] },
			},
			rules: { "main/File": { view: "menu" }, [`menu/${item}`]: { view: "exported" } },
			closes: { menu: "main" },
		});
		const take = await firstTake(menu("Export"), async ({ click }) => {
			await click("main", "File");
			await click("menu", "Export");
		});
		const again = await shootAgain(take, menu("Save a copy"), {
			answers: [
				(app) => {
					app.loseKeyboard();
					return { do: "same place" };
				},
			],
		});
		expect(again.questions).toMatchObject([{ kind: "missing", maybe: "Save a copy" }]);
		expect(again.app.log).toEqual([
			"click File",
			"focus 7",
			// While the recording is paused.
			"click File",
			"click Save a copy",
		]);
		expect(again.steps.map(({ label }) => label)).toEqual(["File", "Save a copy"]);
	});

	it("lets go when someone else takes the mouse", async () => {
		const take = await createProject();
		const again = await shootAgain(take, taskbook, {
			onStep: (step, _index, app) => {
				if (step.action === "type") app.moveMouse(200);
			},
			answers: [{ do: "stop" }],
		});
		expect(again.questions).toMatchObject([{ kind: "mouse" }]);
		expect(again.error).toBeInstanceOf(PlayStopped);
	});

	it("finds the bin of the right row, and where a drag ends", async () => {
		const take = await firstTake(taskbook, async ({ app, steps, click }) => {
			await click("main", "bin", rows[0]);
			await app.clock.wait(800);
			await steps.record("drag", undefined, async (draft) => {
				const { box, at } = middleOf(taskbook, "main", rows[1]);
				draft.at = { x: at.x + AREA.x, y: at.y + AREA.y };
				draft.to = { x: draft.at.x + 200, y: draft.at.y };
				draft.label = rows[1];
				draft.box = { ...box, x: box.x + AREA.x, y: box.y + AREA.y };
				await app.desktop.drag(draft.at, draft.to);
			});
		});
		const sorted = [rows[2], rows[0], rows[1]];
		const again = await shootAgain(take, {
			...taskbook,
			views: {
				main: {
					...main,
					labels: sorted.map((text, index) => ({ text, x: 40, y: 80 + index * 50 })),
				},
			},
		});
		expect(again.questions).toEqual([]);
		const [click, drag] = again.steps;
		expect(click.at?.cy).toBeCloseTo((87 + 50) / AREA.height, 2);
		expect(drag.at?.cy).toBeCloseTo((87 + 100) / AREA.height, 2);
		expect((drag.to?.cx ?? 0) - (drag.at?.cx ?? 0)).toBeCloseTo(200 / AREA.width, 2);
		expect(drag.to?.cy).toBeCloseTo(drag.at?.cy ?? 0, 2);
	});

	it("types private text without saving it, and leaves it out when it isn't given", async () => {
		const take = await createProject();
		const change = (plan: PlannedStep[]) =>
			plan.map(
				({ text, ...step }): PlannedStep =>
					text === undefined ? step : { ...step, secret: true },
			);
		const typing = take.steps[2].id;
		const again = await shootAgain(take, taskbook, {
			change,
			texts: new Map([[typing, "hunter2"]]),
		});
		expect(again.app.log).toContain("type hunter2 in dialog");
		expect(JSON.stringify(again.steps)).not.toContain("hunter2");
		expect(again.steps[2]).toMatchObject({ id: typing, secret: true });
		const without = await shootAgain(take, taskbook, { change });
		expect(without.app.log).toEqual(["click New project", "click Create"]);
	});
});
