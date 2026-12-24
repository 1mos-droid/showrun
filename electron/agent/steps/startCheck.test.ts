import { describe, expect, it } from "vitest";
import type { PlannedStep } from "../../../src/shared/agentSteps";
import type { ShootAnswer, ShootProblem } from "../../../src/shared/shootAgain";
import { boxOf, type Drawn, paint, readDrawn } from "./drawnScreen";
import type { Target } from "./findTarget";
import { edgesOf, lookOf, overviewOf } from "./looks";
import type { OldTake } from "./oldTake";
import { PlayStopped } from "./player";
import type { Seen } from "./screenNow";
import { checkStart } from "./startCheck";

const show = (drawn: Drawn): Seen => {
	const picture = paint(drawn);
	return {
		picture,
		edges: edgesOf(picture),
		area: { x: 0, y: 0, width: 640, height: 400 },
		read: async (part) => readDrawn(drawn, part),
	};
};
const others = ["Projects", "Website launch", "Quarterly report"].map((text, index) => ({
	text,
	x: 20,
	y: 20 + index * 60,
}));
const page = (...labels: [text: string, x: number][]): Drawn => ({
	labels: [...others, ...labels.map(([text, x]) => ({ text, x, y: 20 }))],
});
const before = page(["New project", 480]);

/** What the last take knows of a click at a place, with a label or without. */
function targetIn(drawn: Drawn, text: string | null, at = { x: 300, y: 320 }): Target {
	const label = drawn.labels?.find((other) => other.text === text);
	const box = label && boxOf(label);
	const point = box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : at;
	const look = lookOf(show(drawn).edges, point, box);
	return {
		at: point,
		...(text && box ? { label: text, box } : {}),
		looks: look ? [look] : [],
		size: { width: 640, height: 400 },
	};
}

async function check(
	now: Drawn,
	{
		first = { id: "a", action: "click", label: "New project" },
		target = targetIn(before, "New project"),
		answers = [],
		windows = [],
		newLabels,
	}: {
		first?: PlannedStep;
		target?: Target;
		answers?: ShootAnswer[];
		windows?: string[];
		newLabels?: boolean;
	} = {},
) {
	const old: OldTake = {
		steps: new Map([["a", { target, screen: overviewOf(show(before).edges) }]]),
		labels: async () => readDrawn(before),
	};
	const plan: PlannedStep[] = [
		{ id: "c", action: "chapter", note: "Create a project" },
		first,
		{ id: "b", action: "type", text: "Website" },
	];
	const asked: ShootProblem[] = [];
	const renamed = new Map<string, string>();
	const result = await checkStart({
		plan,
		old,
		renamed,
		newLabels,
		desktop: {
			windows: async () =>
				windows.map((title) => ({
					address: title,
					title,
					appClass: "",
					monitor: "",
					workspace: "",
					focused: false,
				})),
		},
		look: async () => show(now),
		ask: async ({ step, ...problem }) => {
			asked.push(problem);
			const answer = answers.shift();
			if (!answer) throw new Error(`Unexpected question about ${step.id}`);
			return answer;
		},
		patienceMs: 0,
		signal: new AbortController().signal,
	});
	return { ...result, asked, renamed: [...renamed], first: result.plan[1] };
}

describe("checking that the app is where the demo starts", () => {
	it("doesn't ask when the first button is there, wherever it is now", async () => {
		for (const now of [before, { ...page(["New project", 200]), dark: true }]) {
			const { asked, first } = await check(now);
			expect(asked).toEqual([]);
			expect(first.id).toBe("a");
		}
	});

	it("tells what is in its place now, and takes the new name for later", async () => {
		const now = page(["Create project", 470]);
		const { asked, renamed, first, old } = await check(now, {
			answers: [{ do: "label", label: "Create project" }],
		});
		expect(asked).toEqual([{ kind: "start", maybe: "Create project" }]);
		expect(renamed).toEqual([["New project", "Create project"]]);
		expect(first.label).toBe("Create project");
		expect(old.steps.get("a")?.target).toMatchObject({ label: "Create project", looks: [] });
	});

	it("asks again when the new name isn't there either", async () => {
		const { asked, first } = await check(page(), {
			answers: [{ do: "label", label: "Create project" }, { do: "same place" }],
		});
		expect(asked).toEqual([{ kind: "start" }, { kind: "start" }]);
		expect(first.label).toBe("Create project");
	});

	it("takes a place that someone points at", async () => {
		const at = { cx: 270 / 640, cy: 27 / 400 };
		const { renamed, old } = await check(page(["Create project", 200]), {
			answers: [{ do: "point", at }],
		});
		expect(renamed).toEqual([["New project", "Create project"]]);
		const target = old.steps.get("a")?.target;
		expect(target).toMatchObject({ label: "Create project" });
		expect(target?.at?.x).toBeCloseTo(270);
		expect(target?.looks).toHaveLength(1);
	});

	it("accepts another language in the same place without a question", async () => {
		const { asked } = await check(page(["Neues Projekt", 470]), { newLabels: true });
		expect(asked).toEqual([]);
	});

	it("leaves a step out, and looks at the next one", async () => {
		const { asked, plan } = await check(page(), { answers: [{ do: "skip" }] });
		expect(asked).toHaveLength(1);
		expect(plan.map(({ id }) => id)).toEqual(["c", "b"]);
	});

	it("goes by the whole screen when the first step is on an empty place", async () => {
		const first: PlannedStep = { id: "a", action: "click" };
		const target = targetIn(before, null);
		expect(target.looks).toEqual([]);
		expect((await check(before, { first, target })).asked).toEqual([]);
		const other: Drawn = { labels: [{ text: "Sign in to go on", x: 250, y: 180 }] };
		const { asked } = await check(other, { first, target, answers: [{ do: "same place" }] });
		expect(asked).toEqual([{ kind: "start" }]);
	});

	it("names a window that has to be open", async () => {
		const first: PlannedStep = { id: "a", action: "focus_window", window: { title: "Notes" } };
		expect((await check(before, { first, windows: ["Notes"] })).asked).toEqual([]);
		const { asked } = await check(before, { first, answers: [{ do: "same place" }] });
		expect(asked).toEqual([{ kind: "window" }]);
	});

	it("has nothing to play when every step is left out", async () => {
		const next: ShootAnswer[] = [{ do: "skip" }];
		const only: PlannedStep = { id: "a", action: "click", label: "New project" };
		const old: OldTake = {
			steps: new Map([
				[
					"a",
					{
						target: targetIn(before, "New project"),
						screen: overviewOf(show(before).edges),
					},
				],
			]),
			labels: async () => [],
		};
		await expect(
			checkStart({
				plan: [only],
				old,
				renamed: new Map(),
				desktop: { windows: async () => [] },
				look: async () => show(page()),
				ask: async () => next.shift() ?? { do: "stop" },
				patienceMs: 0,
				signal: new AbortController().signal,
			}),
		).rejects.toBeInstanceOf(PlayStopped);
	});
});
