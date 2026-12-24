import { describe, expect, it } from "vitest";
import type { AgentStep } from "../../../shared/agentSteps";
import { inEnglish } from "../../../shared/stepWords";
import {
	type AnnotationRegion,
	type ClipRegion,
	DEFAULT_ANNOTATION_STYLE,
	DEFAULT_CROP_REGION,
} from "../types";
import { planGuide } from "./guidePlan";

const click = (id: string, atMs: number, more: Partial<AgentStep> = {}): AgentStep => ({
	id,
	action: "click",
	startMs: atMs - 300,
	pressMs: atMs,
	endMs: atMs + 60,
	at: { cx: 0.5, cy: 0.5 },
	label: "New project",
	box: { x: 0.45, y: 0.48, width: 0.1, height: 0.04 },
	...more,
});
const type = (id: string, startMs: number, more: Partial<AgentStep> = {}): AgentStep => ({
	id,
	action: "type",
	startMs,
	endMs: startMs + 800,
	text: "Website",
	...more,
});
const blur = (more: Partial<AnnotationRegion> = {}): AnnotationRegion => ({
	id: "blur",
	type: "blur",
	content: "",
	startMs: 0,
	endMs: 60_000,
	position: { x: 40, y: 45 },
	size: { width: 20, height: 10 },
	style: DEFAULT_ANNOTATION_STYLE,
	zIndex: 1,
	...more,
});
const whole: ClipRegion[] = [{ id: "clip", startMs: 0, endMs: 10_000, speed: 1 }];

function plan(
	steps: AgentStep[],
	{
		clips = whole,
		annotations = [],
	}: { clips?: ClipRegion[]; annotations?: AnnotationRegion[] } = {},
) {
	return planGuide({
		title: "Website",
		steps,
		clips,
		annotations,
		crop: DEFAULT_CROP_REGION,
		t: inEnglish,
	});
}
const texts = (guide: ReturnType<typeof plan>) =>
	guide.sections.flatMap(({ steps }) => steps.map(({ text }) => text));

describe("planGuide", () => {
	it("shows a click just before it happens and typing once it is done", () => {
		const guide = plan([
			click("a", 1000, { note: "Opens the form." }),
			type("b", 2000),
			{ id: "c", action: "keys", startMs: 3500, endMs: 3550, keys: "enter" },
		]);
		expect(guide.sections).toEqual([
			{
				id: "all",
				steps: [
					{
						id: "a",
						text: "Click “New project”",
						note: "Opens the form.",
						picture: {
							atMs: 980,
							mark: { x: 0.45, y: 0.48, width: 0.1, height: 0.04 },
						},
					},
					{ id: "b", text: "Type “Website”", picture: { atMs: 3200 } },
					{ id: "c", text: "Press Enter" },
				],
			},
		]);
		expect(guide.result).toEqual({ atMs: 9940 });
	});

	it("ends with the result, unless the last picture shows it", () => {
		const typed = plan([click("a", 1000), type("b", 8400)]);
		expect(typed.sections[0].steps[1].picture).toEqual({ atMs: 9600 });
		expect(typed.result).toBeUndefined();
		// A click's picture shows how it was before.
		expect(plan([click("a", 9500)]).result).toEqual({ atMs: 9940 });
		expect(plan([type("b", 6000)]).result).toEqual({ atMs: 9940 });
	});

	it("marks where text was typed, unless its picture is the last one", () => {
		const typedAt = { x: 0.3, y: 0.4, width: 0.1, height: 0.03 };
		const enter = (startMs: number): AgentStep => ({
			id: "enter",
			action: "keys",
			keys: "enter",
			startMs,
			endMs: startMs + 50,
		});
		const steps = [type("a", 1000, { typedAt }), enter(3000), type("b", 9000, { typedAt })];
		const pictures = plan(steps).sections[0].steps.map(({ picture }) => picture);
		expect(pictures.map((picture) => picture?.mark)).toEqual([typedAt, undefined, undefined]);
		// A blur over that place hides the text, wherever the last click was.
		const hidden = blur({ position: { x: 28, y: 38 }, size: { width: 15, height: 8 } });
		expect(texts(plan([steps[0]], { annotations: [hidden] }))).toEqual(["Type private text"]);
	});

	it("has a section for every chapter that shows something", () => {
		const chapter = (id: string, startMs: number, note: string): AgentStep => ({
			id,
			action: "chapter",
			startMs,
			endMs: startMs,
			note,
		});
		const guide = plan([
			chapter("one", 0, "Create a project"),
			click("a", 1000),
			chapter("two", 3000, "Wait a little"),
			{ id: "w", action: "wait", startMs: 3000, endMs: 4000 },
			chapter("three", 5000, "Open it"),
			click("b", 6000, { label: "Website" }),
		]);
		expect(guide.sections.map(({ title, steps }) => [title, steps.length])).toEqual([
			["Create a project", 1],
			["Open it", 1],
		]);
	});

	it("leaves out what was cut out, and follows the order and the speed of the video", () => {
		const guide = plan([click("a", 1000), click("b", 3000), click("c", 5000)], {
			clips: [
				{
					id: "2",
					startMs: 1000,
					endMs: 3000,
					sourceStartMs: 0,
					sourceEndMs: 2000,
					speed: 1,
				},
				{
					id: "1",
					startMs: 0,
					endMs: 1000,
					sourceStartMs: 4000,
					sourceEndMs: 6000,
					speed: 2,
				},
			],
		});
		const [section] = guide.sections;
		expect(section.steps.map(({ id, picture }) => [id, picture?.atMs])).toEqual([
			["c", 480],
			["a", 1980],
		]);
	});

	it("doesn't take a picture from before the part where a step happens", () => {
		const guide = plan([click("a", 4005)], {
			clips: [
				{ id: "1", startMs: 0, endMs: 1000, sourceStartMs: 0, sourceEndMs: 1000, speed: 1 },
				{
					id: "2",
					startMs: 1000,
					endMs: 3000,
					sourceStartMs: 4000,
					sourceEndMs: 6000,
					speed: 1,
				},
			],
		});
		expect(guide.sections[0].steps[0].picture?.atMs).toBe(1000);
	});

	it("never says what a blur hides", () => {
		const isPrivate = {
			label: "alice@example.com",
			// The picture shows where it is.
			near: { text: "Owner", box: { x: 0.1, y: 0.1, width: 0.1, height: 0.04 } },
		};
		expect(texts(plan([click("a", 1000, isPrivate)]))).toEqual(["Click “alice@example.com”"]);
		expect(texts(plan([click("a", 1000, isPrivate)], { annotations: [blur()] }))).toEqual([
			"Click the marked place",
		]);
		// It is about the time of the step.
		expect(texts(plan([click("a", 1000)], { annotations: [blur({ startMs: 5000 })] }))).toEqual(
			["Click “New project”"],
		);
	});

	it("never says what was typed into a blurred field or typed in private", () => {
		const steps = [click("a", 1000, { label: "Key" }), type("b", 2000, { text: "abc123" })];
		expect(texts(plan(steps))).toEqual(["Click “Key”", "Type “abc123”"]);
		expect(texts(plan(steps, { annotations: [blur()] }))).toEqual([
			"Click the marked place",
			"Type private text",
		]);
		expect(texts(plan([type("b", 2000, { text: undefined, secret: true })]))).toEqual([
			"Type private text",
		]);
	});

	it("points at a place that has no name", () => {
		const nameless = { label: undefined, box: undefined };
		expect(
			texts(
				plan([
					click("a", 1000, nameless),
					click("b", 2000, { ...nameless, count: 2 }),
					click("c", 3000, { ...nameless, button: "right" }),
					click("d", 4000, { ...nameless, action: "drag", to: { cx: 0.9, cy: 0.5 } }),
				]),
			),
		).toEqual([
			"Click the marked place",
			"Double-click the marked place",
			"Right-click the marked place",
			"Drag from the marked place",
		]);
	});

	it("leaves out how the pointer and the window got there", () => {
		const steps: AgentStep[] = [
			{ id: "w", action: "focus_window", startMs: 0, endMs: 100, window: { title: "App" } },
			{ ...click("m", 900), action: "move", pressMs: undefined },
			click("a", 1000),
			{ ...click("n", 2000), action: "move", pressMs: undefined, label: undefined },
			{ ...click("o", 3000, { label: "Budget" }), action: "move", pressMs: undefined },
			{
				id: "x",
				action: "focus_window",
				startMs: 4000,
				endMs: 4100,
				window: { title: "Mail" },
			},
		];
		expect(texts(plan(steps))).toEqual([
			"Click “New project”",
			"Point at “Budget”",
			"Bring “Mail” to the front",
		]);
	});
});
