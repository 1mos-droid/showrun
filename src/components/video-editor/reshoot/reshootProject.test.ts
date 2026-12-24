import { describe, expect, it } from "vitest";
import type { AgentStep, AgentStepBox } from "../../../shared/agentSteps";
import type { AnnotationRegion, AudioRegion, ClipRegion, ZoomRegion } from "../types";
import { DEFAULT_ANNOTATION_STYLE, DEFAULT_WEBCAM_OVERLAY } from "../types";
import { reshootProject, type Sounds, type Take } from "./reshootProject";

const box = (x: number, y: number, width = 0.1, height = 0.04): AgentStepBox => ({
	x,
	y,
	width,
	height,
});

function click(id: string, pressMs: number, label: string, place: AgentStepBox): AgentStep {
	return {
		id,
		action: "click",
		startMs: pressMs - 400,
		pressMs,
		endMs: pressMs + 300,
		label,
		box: place,
		at: { cx: place.x + place.width / 2, cy: place.y + place.height / 2 },
	};
}

const typing = (id: string, startMs: number, text: string): AgentStep => ({
	id,
	action: "type",
	startMs,
	endMs: startMs + 1000,
	text,
});

const from: Take = {
	durationMs: 12_000,
	steps: [
		click("new", 2000, "New project", box(0.85, 0.05)),
		typing("name", 4000, "Website"),
		click("create", 7000, "Create", box(0.6, 0.6)),
	],
};

/** The button is on the left now and has another name, and the app is slower. */
const to: Take = {
	durationMs: 16_000,
	steps: [
		click("new", 2500, "Create project", box(0.05, 0.05, 0.14)),
		typing("name", 7500, "Website"),
		click("create", 10_500, "Create", box(0.6, 0.6)),
	],
};

const whole: ClipRegion[] = [{ id: "clip-1", startMs: 0, endMs: 12_000, speed: 1 }];

const zoom = (startMs: number, endMs: number, cx: number, cy: number): ZoomRegion => ({
	id: `zoom-${startMs}`,
	startMs,
	endMs,
	depth: 3,
	focus: { cx, cy },
	focusSpace: "source",
	mode: "manual",
});

const note = (
	startMs: number,
	endMs: number,
	[x, y, width, height]: [number, number, number, number],
	rest: Partial<AnnotationRegion> = {},
): AnnotationRegion => ({
	id: "annotation-1",
	startMs,
	endMs,
	type: "text",
	content: "Start here",
	position: { x, y },
	size: { width, height },
	style: DEFAULT_ANNOTATION_STYLE,
	zIndex: 1,
	...rest,
});

const texts = (report: { notes: { text: string; check?: true }[] }, check: boolean) =>
	report.notes.filter((entry) => Boolean(entry.check) === check).map(({ text }) => text);

describe("an edit made again", () => {
	it("keeps its timing, and leaves the extra waiting out", () => {
		const { editor, report } = reshootProject({ clipRegions: whole }, from, to);
		// 3 s more after the first click, and half a second more at the start and the end.
		expect(editor.clipRegions).toEqual([
			{ id: "clip-1", startMs: 0, endMs: 3000, speed: 1, sourceStartMs: 500 },
			{ id: "clip-2", startMs: 3000, endMs: 12_000, speed: 1, sourceStartMs: 6500 },
		]);
		expect(report.lengthMs).toEqual({ before: 12_000, after: 12_000 });
		expect(texts(report, false)).toEqual([
			"All 3 steps are there again.",
			"“New project” is called “Create project” now.",
			"4.0 seconds of extra waiting are left out.",
		]);
	});

	it("zooms in where the button is now", () => {
		const { editor, report } = reshootProject(
			{
				clipRegions: whole,
				zoomRegions: [zoom(1500, 3000, 0.9, 0.07), zoom(6500, 8000, 0.65, 0.62)],
			},
			from,
			to,
		);
		expect(editor.zoomRegions).toMatchObject([
			{ startMs: 1500, endMs: 3000, focus: { cx: 0.12, cy: 0.07 } },
			{ startMs: 6500, endMs: 8000, focus: { cx: 0.65, cy: 0.62 } },
		]);
		expect(texts(report, true)).toEqual([]);
		expect(texts(report, false)).toContain("A zoom moved with its button.");
	});

	it("counts a zoom's place in the cropped picture", () => {
		const { editor } = reshootProject(
			{
				clipRegions: whole,
				cropRegion: { x: 0, y: 0, width: 1, height: 0.5 },
				zoomRegions: [{ ...zoom(1500, 3000, 0.9, 0.14), focusSpace: "viewport" }],
			},
			from,
			{ ...to, steps: [{ ...to.steps[0], box: box(0.85, 0.2) }, ...to.steps.slice(1)] },
		);
		expect(editor.zoomRegions?.[0].focus).toEqual({ cx: 0.9, cy: 0.14 + 0.3 });
	});

	it("says when a zoom can't show everything any more", () => {
		const apart: Take = {
			...from,
			steps: [
				click("new", 2000, "New project", box(0.6, 0.55)),
				typing("name", 4000, "Website"),
				click("create", 7000, "Create", box(0.6, 0.6)),
			],
		};
		const { report } = reshootProject(
			{ clipRegions: whole, zoomRegions: [zoom(1500, 8000, 0.65, 0.63)] },
			apart,
			{
				...apart,
				steps: [click("new", 2000, "New project", box(0, 0)), ...apart.steps.slice(1)],
			},
		);
		expect(texts(report, true)).toEqual([
			"This zoom no longer shows the click on “New project”: the places it covered moved apart.",
		]);
	});

	it("moves notes and arrows with their button, and leaves the others", () => {
		const beside = note(1000, 3000, [70, 5, 14, 4]);
		const title = note(1000, 3000, [40, 45, 20, 10], { id: "annotation-2", content: "Hi" });
		const pointing = note(6000, 7500, [71, 60, 10, 4], {
			id: "annotation-3",
			type: "figure",
			content: "",
		});
		const { editor, report } = reshootProject(
			{ clipRegions: whole, annotationRegions: [beside, title, pointing] },
			from,
			{
				...to,
				steps: [
					...to.steps.slice(0, 2),
					click("create", 10_500, "Create", box(0.3, 0.7, 0.2)),
				],
			},
		);
		const [one, two, three] = editor.annotationRegions ?? [];
		// There is no room to the left of it any more, so it goes as far as it can.
		expect(one.position).toEqual({ x: 0, y: 5 });
		expect(two.position).toEqual(title.position);
		// The button's right side went from 0.7 to 0.5, and it is lower now.
		expect(three.position.x).toBeCloseTo(51);
		expect(three.position.y).toBeCloseTo(70);
		expect(texts(report, true)).toEqual([
			"The note “Start here” moved with its button, but there is little room left. Check that it still points at it.",
		]);
	});

	it("covers the old and the new place with a blur, for longer", () => {
		const blur = note(1800, 3000, [84, 4, 12, 6], { type: "blur", content: "" });
		const other = note(3000, 4000, [10, 80, 12, 6], { id: "annotation-7", trackIndex: 0 });
		const { editor, report } = reshootProject(
			{ clipRegions: whole, annotationRegions: [blur, other] },
			from,
			to,
		);
		const [old, copy] = (editor.annotationRegions ?? []).filter(({ type }) => type === "blur");
		expect(old).toMatchObject({ id: "annotation-1", startMs: 1300, endMs: 3500 });
		expect(old.position.x).toBeCloseTo(84);
		expect(copy).toMatchObject({ id: "annotation-8", startMs: 1300, endMs: 3500 });
		expect(copy.position.x).toBeCloseTo(84 - 78);
		// Each one can be seen and picked in the timeline.
		expect(new Set([old.trackIndex ?? 0, copy.trackIndex ?? 0, 0]).size).toBe(3);
		expect(texts(report, true)).toEqual([
			"Check that this blur covers what it should. It covers the old and the new place.",
		]);
	});

	it("covers the whole way of a blur that followed something", () => {
		const keys = [
			{ atMs: 0, dx: 0, dy: 0, width: 1, height: 1 },
			{ atMs: 1000, dx: 10, dy: 20, width: 1, height: 2 },
		];
		const maskTrack = { offsetMs: 0, rate: 1, keys };
		const tracked = note(8000, 9000, [10, 20, 10, 5], { type: "blur", content: "", maskTrack });
		const group = note(0, 12_000, [0, 0, 100, 100], {
			id: "annotation-2",
			type: "blur",
			maskGroup: {
				offsetMs: 0,
				rate: 1,
				areas: [
					{
						startMs: 9000,
						endMs: 10_000,
						position: { x: 50, y: 50 },
						size: { width: 10, height: 10 },
						maskTrack,
					},
				],
			},
		});
		const { editor } = reshootProject(
			{ clipRegions: whole, annotationRegions: [tracked, group] },
			from,
			from,
		);
		const [first, second] = editor.annotationRegions ?? [];
		expect(first).not.toHaveProperty("maskTrack");
		expect(first).toMatchObject({ startMs: 7500, endMs: 9500 });
		expect(first.position.x).toBeCloseTo(10);
		expect(first.position.y).toBeCloseTo(20);
		expect(first.size.width).toBeCloseTo(20);
		expect(first.size.height).toBeCloseTo(30);
		expect(second).not.toHaveProperty("maskGroup");
		expect(second).toMatchObject({ startMs: 8500, endMs: 10_500 });
		expect(second.position.x).toBeCloseTo(50);
		expect(second.size.height).toBeCloseTo(40);
	});

	it("moves captions with their steps, and finds the old name of a button", () => {
		const cue = (id: string, startMs: number, endMs: number, text: string) => ({
			id,
			startMs,
			endMs,
			text,
			words: [{ text, startMs, endMs: startMs + 200 }],
		});
		const { editor, report } = reshootProject(
			{
				clipRegions: whole,
				autoCaptions: [
					cue("1", 1200, 2200, "Click New project."),
					cue("2", 4000, 5000, "Name it"),
					cue("3", 6500, 7500, "Newer projects"),
				],
			},
			from,
			to,
		);
		expect(editor.autoCaptions).toMatchObject([
			{ startMs: 1700, endMs: 2700, words: [{ startMs: 1700, endMs: 1900 }] },
			{ startMs: 7500, endMs: 8500 },
			{ startMs: 10_000, endMs: 11_000 },
		]);
		expect(texts(report, true)).toEqual([
			"The caption “Click New project.” still says “New project”. The button is called “Create project” now.",
		]);
	});

	it("says when what a zoom and a note were on is gone, but not all they were shown with", () => {
		const { editor, report } = reshootProject(
			{
				clipRegions: whole,
				zoomRegions: [
					zoom(1500, 5000, 0.9, 0.07),
					{ ...zoom(5000, 6000, 0.9, 0.07), mode: "auto" },
				],
				annotationRegions: [note(1500, 5000, [70, 5, 14, 4])],
			},
			from,
			{ ...from, steps: from.steps.slice(1) },
		);
		expect(editor.zoomRegions).toHaveLength(2);
		expect(editor.annotationRegions).toHaveLength(1);
		expect(texts(report, true)).toEqual([
			"This zoom showed the click on “New project”, which is gone. Check where it looks now.",
			"The note “Start here” was next to the click on “New project”, which is gone. Check whether it still fits.",
		]);
	});

	it("drops what was only about a step that is gone", () => {
		const { editor, report } = reshootProject(
			{
				clipRegions: whole,
				zoomRegions: [zoom(6500, 8000, 0.65, 0.62), zoom(1500, 3000, 0.9, 0.07)],
				annotationRegions: [note(6800, 7600, [60, 50, 10, 5])],
				autoCaptions: [{ id: "1", startMs: 6600, endMs: 7600, text: "Done" }],
			},
			from,
			{ ...from, steps: from.steps.slice(0, 2) },
		);
		expect(editor.zoomRegions).toHaveLength(1);
		expect(editor.annotationRegions).toEqual([]);
		expect(editor.autoCaptions).toEqual([]);
		expect(texts(report, false)).toEqual([
			"2 of 3 steps are there again.",
			"The click on “Create” is not in it any more.",
			"A zoom is gone, together with the click on “Create”.",
			"The note “Start here” is gone, together with the click on “Create”.",
		]);
		expect(texts(report, true)).toEqual([
			"The caption “Done” is gone, because what it was about is.",
		]);
	});

	it("takes the edits of a step along when it is done at another moment", () => {
		const [first, name, create] = from.steps;
		const later = { ...first, startMs: 9600, pressMs: 10_000, endMs: 10_300 };
		const { editor, report } = reshootProject(
			{
				clipRegions: whole,
				zoomRegions: [zoom(1500, 3000, 0.9, 0.07)],
				annotationRegions: [note(1000, 3000, [70, 5, 14, 4])],
				autoCaptions: [{ id: "1", startMs: 1500, endMs: 2500, text: "Look" }],
			},
			from,
			{ durationMs: 12_000, steps: [name, create, later] },
		);
		// It took 700 ms at its old place. The video ends with it now.
		expect(editor.clipRegions).toMatchObject([
			{ startMs: 0, endMs: 1600 },
			{ startMs: 1600, endMs: 7200, sourceStartMs: 2300 },
			{ startMs: 7200, endMs: 10_200, sourceStartMs: 9000 },
		]);
		expect(editor.zoomRegions).toMatchObject([{ startMs: 7700, endMs: 9200 }]);
		expect(editor.annotationRegions).toMatchObject([{ startMs: 7200, endMs: 9200 }]);
		expect(editor.autoCaptions).toMatchObject([{ startMs: 9500, endMs: 10_500 }]);
		expect(texts(report, false)).toContain(
			"The click on “New project” is done at another moment now. Its zooms and notes went along.",
		);
	});

	it("keeps music whole, and ends it with the video", () => {
		const music: AudioRegion = {
			id: "audio-1",
			startMs: 0,
			endMs: 12_000,
			audioPath: "/music.mp3",
			volume: 0.5,
		};
		// A new step at the end makes the video longer.
		const longer = {
			durationMs: 20_000,
			steps: [...from.steps, click("more", 14_000, "Share", box(0.2, 0.2))],
		};
		const play = (region: AudioRegion, now: Take, sounds?: Sounds) =>
			reshootProject({ clipRegions: whole, audioRegions: [region] }, from, now, sounds);
		const long = play(music, longer, { fileMs: new Map([["audio-1", 60_000]]) });
		expect(long.report.lengthMs.after).toBe(13_900);
		expect(long.editor.audioRegions).toEqual([{ ...music, endMs: 13_900 }]);
		const short = play(music, longer);
		expect(short.editor.audioRegions).toEqual([music]);
		expect(texts(short.report, true)).toEqual([
			"The music ends 1.9 s before the video does. It isn't any longer.",
		]);
		const quick = play(music, { durationMs: 8000, steps: from.steps });
		expect(quick.editor.audioRegions).toEqual([{ ...music, endMs: 8000 }]);
		// One that starts at a step starts there again.
		const sting = { ...music, startMs: 7000, endMs: 8000 };
		expect(play(sting, to).editor.audioRegions).toEqual([sting]);
	});

	it("splits a voice at its pauses, and moves its captions along", () => {
		const voice: AudioRegion = {
			id: "audio-1",
			startMs: 0,
			endMs: 12_000,
			audioPath: "/voice.wav",
			volume: 1,
		};
		// The app is faster now: 1 s is missing between the first click and the typing.
		const faster: Take = {
			durationMs: 11_000,
			steps: [
				from.steps[0],
				typing("name", 3000, "Website"),
				click("create", 6000, "Create", box(0.6, 0.6)),
			],
		};
		const speech = new Map([
			[
				"audio-1",
				[
					{ startMs: 500, endMs: 1800 },
					{ startMs: 4000, endMs: 4800 },
					{ startMs: 6500, endMs: 7400 },
				],
			],
		]);
		const { editor } = reshootProject(
			{
				clipRegions: whole,
				audioRegions: [voice],
				autoCaptions: [{ id: "1", startMs: 4000, endMs: 4800, text: "Name it" }],
			},
			from,
			faster,
			{ speech },
		);
		expect(editor.audioRegions).toEqual([
			{ ...voice, endMs: 1900 },
			{ ...voice, id: "audio-2", startMs: 1900, endMs: 11_000, sourceStartMs: 2900 },
		]);
		expect(editor.autoCaptions).toMatchObject([{ startMs: 3000, endMs: 3800 }]);
	});

	it("takes the old take's own voice along, where it could be heard", () => {
		const settings = { "clip-3": { mic: { volume: 0.4, normalize: true } } };
		const sound: AudioRegion = {
			id: "audio-4",
			startMs: 100,
			endMs: 300,
			audioPath: "/click.wav",
			volume: 1,
		};
		const { editor, report } = reshootProject(
			{
				clipRegions: [
					{ id: "clip-1", startMs: 0, endMs: 1000, speed: 1 },
					{ id: "clip-2", startMs: 1000, endMs: 3000, speed: 1 },
					{ id: "clip-3", startMs: 3000, endMs: 5000, speed: 1 },
					{ id: "clip-4", startMs: 5000, endMs: 6000, speed: 2, sourceStartMs: 5000 },
					{
						id: "clip-5",
						startMs: 6000,
						endMs: 11_000,
						speed: 1,
						sourceStartMs: 7000,
						muted: true,
					},
				],
				sourceAudioTrackSettingsByClip: settings,
				audioRegions: [sound],
			},
			from,
			from,
			{
				voice: {
					audioPath: "/old.mic.wav",
					// The microphone started 200 ms after the picture.
					delayMs: 200,
					speech: [
						{ startMs: 100, endMs: 1500 },
						{ startMs: 2500, endMs: 3500 },
						{ startMs: 5000, endMs: 5500 },
						{ startMs: 8000, endMs: 9000 },
					],
				},
			},
		);
		const voice = { audioPath: "/old.mic.wav", trackIndex: 1 };
		expect(editor.audioRegions).toEqual([
			sound,
			// The first two clips go on without a cut, so this is one sound.
			{
				...voice,
				id: "audio-5",
				startMs: 200,
				endMs: 3000,
				sourceStartMs: 0,
				volume: 1,
				normalize: false,
			},
			{
				...voice,
				id: "audio-6",
				startMs: 3000,
				endMs: 5000,
				sourceStartMs: 2800,
				volume: 0.4,
				normalize: true,
			},
		]);
		expect(texts(report, true)).toEqual([
			"Your voice is missing where the old video ran at another speed.",
		]);
	});

	it("leaves out what no editor could show", () => {
		const broken = [{ id: "zoom-9" }, null, zoom(1500, 3000, Number.NaN, 0)];
		const { editor } = reshootProject(
			{
				clipRegions: whole,
				zoomRegions: [...broken, zoom(6500, 8000, 0.65, 0.62)] as ZoomRegion[],
				annotationRegions: [
					{ id: "annotation-1", startMs: 0, endMs: 5 },
				] as AnnotationRegion[],
				cropRegion: { x: 0 } as never,
			},
			from,
			to,
		);
		expect(editor.zoomRegions).toHaveLength(1);
		expect(editor.annotationRegions).toEqual([]);
		expect(editor).not.toHaveProperty("cropRegion");
	});

	it("switches the camera off and keeps how it looked", () => {
		const webcam = {
			...DEFAULT_WEBCAM_OVERLAY,
			enabled: true,
			sourcePath: "/cam.webm",
			size: 31,
		};
		const { editor, report } = reshootProject({ clipRegions: whole, webcam }, from, to);
		expect(editor.webcam).toMatchObject({ enabled: false, sourcePath: null, size: 31 });
		expect(texts(report, true)).toEqual([
			"The camera picture can't be recorded again, so it is off.",
		]);
	});

	it("keeps the sound settings of a clip that is in two pieces now", () => {
		const settings = { "clip-1": { mic: { volume: 0.4, normalize: true } } };
		const { editor } = reshootProject(
			{ clipRegions: whole, sourceAudioTrackSettingsByClip: settings },
			from,
			to,
		);
		expect(editor.sourceAudioTrackSettingsByClip).toEqual({
			"clip-1": settings["clip-1"],
			"clip-2": settings["clip-1"],
		});
	});

	it("opens a project from before there were clips", () => {
		const { editor } = reshootProject(
			{
				trimRegions: [{ id: "trim-1", startMs: 2500, endMs: 3500 }],
				speedRegions: [{ id: "speed-1", startMs: 5000, endMs: 6000, speed: 2 }],
				// On the recording's clock, as such a project had it.
				zoomRegions: [zoom(6500, 8000, 0.65, 0.62)],
			},
			from,
			to,
		);
		expect(editor.clipRegions).toMatchObject([
			{ startMs: 0, endMs: 2500, sourceStartMs: 500 },
			{ startMs: 2500, endMs: 11_000, sourceStartMs: 7000 },
		]);
		expect(editor.zoomRegions).toMatchObject([{ startMs: 5500, endMs: 7000 }]);
		expect(editor.speedRegions).toMatchObject([{ startMs: 8500, endMs: 9500 }]);
	});

	it("shows the whole new take when none of the old steps is left", () => {
		const { editor, report } = reshootProject(
			{ clipRegions: [{ ...whole[0], endMs: 1000, sourceStartMs: 6700 }] },
			from,
			{ durationMs: 5000, steps: [from.steps[0]] },
		);
		expect(editor.clipRegions?.length).toBeGreaterThan(0);
		expect(report.lengthMs.after).toBeGreaterThan(0);
	});
});
