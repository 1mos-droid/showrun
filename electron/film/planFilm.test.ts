import { describe, expect, it } from "vitest";
import type { AgentStep } from "../../src/shared/agentSteps";
import { momentOf, type PlannedScene } from "../../src/shared/film";
import { draftFilm, stepsToShow } from "./draftFilm";
import { readFilmFile } from "./filmFile";
import { type Demo, planFilm } from "./planFilm";

const box = { x: 0.8, y: 0.05, width: 0.1, height: 0.03 };
const steps: AgentStep[] = [
	{ id: "1", action: "chapter", note: "Create a project", startMs: 100, endMs: 100 },
	{
		id: "2",
		action: "click",
		label: "New project",
		note: "Every project begins here.",
		box,
		startMs: 1400,
		pressMs: 2000,
		endMs: 2100,
	},
	{ id: "3", action: "type", text: "Website", typedAt: box, startMs: 2700, endMs: 3200 },
	{ id: "4", action: "click", label: "Create", box, startMs: 5000, pressMs: 5900, endMs: 6000 },
	{ id: "5", action: "type", text: "", secret: true, startMs: 6500, endMs: 7000 },
];
const demo: Demo = {
	file: "demo.showrun",
	videoPath: "/takes/demo.webm",
	seconds: 8,
	width: 1920,
	height: 1280,
	crop: { x: 0, y: 0, width: 1, height: 1 },
	steps,
};
const SIZE = { width: 1920, height: 1080, fps: 30 };
const plan = (scenes: string, changes: Partial<Demo> = {}) =>
	planFilm(
		readFilmFile(`demo: demo.showrun\nscenes:\n${scenes}`),
		[{ ...demo, ...changes }],
		SIZE,
	);
const only = <K extends PlannedScene["kind"]>(scenes: PlannedScene[], kind: K) =>
	scenes.filter((scene): scene is Extract<PlannedScene, { kind: K }> => scene.kind === kind);

const WHOLE = `
  - say: One
  - show: start
  - click: New project
  - type: Website
  - click: Create
  - show: end
  - end: Me`;

describe("planning a film", () => {
	it("begins every scene on a beat, right after the last one", () => {
		const { plan: film, score } = plan(WHOLE);
		let at = 0;
		for (const scene of film.scenes) {
			expect(scene.start).toBeCloseTo(at, 9);
			expect(scene.length / scene.beat).toBeCloseTo(Math.round(scene.length / scene.beat), 9);
			at += scene.length;
		}
		expect(score.seconds).toBeCloseTo(at, 9);
		expect(film.frames).toBe(Math.round(at * 30));
	});

	it("shows the press exactly when it is heard, on a beat", () => {
		const { plan: film, score } = plan(WHOLE);
		const clicks = score.cues.filter(({ kind }) => kind === "click");
		const pressed = only(film.scenes, "step").filter(({ press }) => press !== undefined);
		expect(pressed.map(({ clip, press = 0 }) => momentOf(clip, press))).toEqual([2, 5.9]);
		for (const [index, scene] of pressed.entries()) {
			const at = scene.start + (scene.press ?? 0);
			expect(clicks[index].at).toBeCloseTo(at, 9);
			expect(at / scene.beat).toBeCloseTo(Math.round(at / scene.beat), 9);
		}
	});

	it("never plays a recording backwards or past its end", () => {
		for (const scene of plan(WHOLE).plan.scenes) {
			if (!("clip" in scene)) continue;
			const { moments } = scene.clip;
			for (const [index, moment] of moments.entries()) {
				expect(moment.shows).toBeGreaterThanOrEqual(moments[index - 1]?.shows ?? 0);
				expect(moment.at).toBeGreaterThanOrEqual(moments[index - 1]?.at ?? 0);
				expect(moment.shows).toBeLessThan(demo.seconds);
			}
		}
	});

	it("lets the music land when the app is there as a whole", () => {
		const { plan: film, score } = plan(WHOLE);
		const [first, second] = only(film.scenes, "reveal");
		const full = score.parts.filter(({ energy }) => energy === "full");
		expect(full.map(({ from }) => from)).toEqual(
			[first, second].map(({ start, turn, beat }) => Math.round((start + turn) / beat)),
		);
		// Every beat has its music, once.
		expect(score.parts[0].from).toBe(0);
		for (const [index, part] of score.parts.slice(1).entries())
			expect(part.from).toBe(score.parts[index].to);
		expect(score.parts[score.parts.length - 1]).toMatchObject({ energy: "close" });
	});

	it("shows the app before the first step, and after the last one", () => {
		const [start, end] = only(plan("  - show: start\n  - show: end").plan.scenes, "reveal");
		expect(momentOf(start.clip, 99)).toBe(1.4);
		expect(momentOf(end.clip, 0)).toBe(7.3);
	});

	it("begins with the button of a step, or with any other place", () => {
		const named: AgentStep[] = [{ ...steps[0], note: "Create" }, ...steps.slice(1)];
		const [step, chapter, place] = only(
			plan("  - show: create\n  - show: New project\n  - show: 3s\n    at: 50% 50%", {
				steps: named,
			}).plan.scenes,
			"reveal",
		);
		expect(momentOf(step.clip, 0)).toBeCloseTo(4.7, 9);
		expect(chapter.near).toEqual(box);
		expect(place.near?.x).toBeCloseTo(0.47, 9);
	});

	it("changes the background from scene to scene", () => {
		const tones = plan(WHOLE).plan.scenes.map(({ tone }) => tone);
		for (const [index, tone] of tones.slice(1).entries()) expect(tone).not.toBe(tones[index]);
	});

	it("takes the next step when a label comes twice", () => {
		const again = { ...steps[1], id: "9", startMs: 6900, pressMs: 7200, endMs: 7300 };
		const { scenes } = plan("  - click: New project\n  - click: new project", {
			steps: [...steps, again],
		}).plan;
		expect(only(scenes, "step").map(({ clip, press = 0 }) => momentOf(clip, press))).toEqual([
			2, 7.2,
		]);
	});

	it("finds the one that a scene means by its number, or by what is beside it", () => {
		const near = { text: "Ama Darko", box: { x: 0.2, y: 0.02, width: 0.1, height: 0.03 } };
		const again = { ...steps[1], id: "9", near, startMs: 6900, pressMs: 7200, endMs: 7300 };
		const all = { steps: [...steps, again] };
		const [second, beside] = only(
			plan(
				"  - click: New project\n    number: 2\n  - click: New project\n    near: ama darko",
				all,
			).plan.scenes,
			"step",
		);
		expect(momentOf(second.clip, second.press ?? 0)).toBe(7.2);
		expect(second).toMatchObject({ lifts: "button", box });
		// The whole card rises, with the name in it.
		expect(beside.lifts).toBe("card");
		expect(beside.box.x).toBeCloseTo(0.2, 9);
		expect(beside.box.width).toBeCloseTo(0.7, 9);
		expect(() => plan("  - click: New project\n    number: 3", all)).toThrow("with number 3");
	});

	it("raises what the pointer only went to, and presses nothing", () => {
		const total: AgentStep = {
			id: "6",
			action: "move",
			label: "Total",
			box,
			startMs: 7100,
			endMs: 7400,
		};
		const { plan: film, score } = plan("  - point at: Total", { steps: [...steps, total] });
		const [scene] = only(film.scenes, "step");
		expect(scene).toMatchObject({ lifts: "card", box });
		expect(scene.press).toBeUndefined();
		expect(momentOf(scene.clip, 0)).toBe(7.4);
		expect(momentOf(scene.clip, 99)).toBeLessThan(demo.seconds);
		expect(score.cues.some(({ kind }) => kind === "click")).toBe(false);
	});

	it("says which steps there are when one is missing", () => {
		expect(() => plan("  - say: Hi\n  - click: Nwe project")).toThrow(
			'Scene 2: demo.showrun has no click on "Nwe project". It has "New project", "Create".',
		);
		expect(() => plan("  - type: Secret")).toThrow('It has "Website".');
		expect(() => plan("  - show: 30s")).toThrow("only 8.0 seconds long");
		expect(() => plan("  - show: Checkout")).toThrow('"Create a project"');
	});

	it("keeps to what the project shows of its recording", () => {
		const crop = { x: 0.5, y: 0, width: 0.5, height: 0.5 };
		const [scene] = only(plan("  - click: Create", { crop }).plan.scenes, "step");
		expect(scene.box.x).toBeCloseTo(0.6, 9);
		expect(scene.box.height).toBeCloseTo(0.06, 9);
		expect(() =>
			plan("  - click: Create", { crop: { x: 0, y: 0, width: 0.5, height: 1 } }),
		).toThrow("cuts away");
	});

	it("says when a recording is too small to come close", () => {
		expect(plan(WHOLE).notes).toEqual([]);
		expect(plan(WHOLE, { width: 960 }).notes[0]).toContain("only 960 pixels wide");
	});

	it("works with any order and with words alone", () => {
		for (const scenes of [
			"  - say: Hi",
			"  - end: Me",
			"  - click: Create",
			"  - show: start\n  - say: Hi",
		]) {
			const { score } = plan(scenes);
			expect(score.parts.every(({ from, to }) => to > from)).toBe(true);
			expect(score.parts.reduce((sum, { from, to }) => sum + to - from, 0)).toBeCloseTo(
				(score.seconds * score.tempo) / 60,
				9,
			);
		}
	});
});

describe("drafting a film", () => {
	it("writes a film that can be made as it is", () => {
		const draft = draftFilm(demo);
		const { scenes } = readFilmFile(draft);
		expect(scenes.map((scene) => scene.do)).toEqual([
			"say",
			"show",
			"click",
			"type",
			"click",
			"show",
			"end",
		]);
		expect(scenes[2]).toMatchObject({
			label: "New project",
			text: "Every project begins here",
		});
		expect(() => planFilm(readFilmFile(draft), [demo], SIZE)).not.toThrow();
	});

	it("leaves out private text, and labels that are only noise", () => {
		const noise = { ...steps[1], id: "8", label: "$y Fi | O" };
		expect(stepsToShow([...steps, noise]).map(({ id }) => id)).toEqual(["2", "3", "4"]);
	});

	it("works for a recording without steps, and with any name", () => {
		const { scenes } = readFilmFile(draftFilm({ file: "a/My #1 demo.showrun", steps: [] }));
		expect(scenes[0]).toEqual({ do: "say", text: "My #1 demo" });
	});
});
