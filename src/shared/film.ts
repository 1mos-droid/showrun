import type { AgentStepBox } from "./agentSteps";

// A launch film as the main process plans it and the film window draws it. All
// times are in seconds and lie on the beat of the music. Places are in points of
// a picture that is 1080 points high.

export const FILM_HEIGHT = 1080;

export type FilmTone = "dark" | "light" | "accent";

export type FilmColors = { dark: string; light: string; accent: string };

/** Words in large type. What stands between asterisks gets the accent colour. */
export type FilmWords = string;

/** A part of a recording. It can run faster, slower and stand still. */
export type FilmClip = {
	/** Which of the film's recordings. */
	source: number;
	/** When in the scene which moment of the recording shows, in order. Between two it runs evenly. */
	moments: { at: number; shows: number }[];
};

type SceneTimes = {
	/** When it begins in the film, and how long it lasts. */
	start: number;
	length: number;
	/** The length of one beat of the music. */
	beat: number;
	tone: FilmTone;
};

/** Only words. */
export type SayScene = SceneTimes & { kind: "say"; text: FilmWords };
/** The camera glides over the app from close by, then shows all of it. */
export type RevealScene = SceneTimes & {
	kind: "reveal";
	text?: FilmWords;
	clip: FilmClip;
	/** When the camera goes back, in seconds from the scene's start. */
	turn: number;
	/** What the camera glides over first. */
	near?: AgentStepBox;
};
/** What a step was on rises out of the app, and is pressed on a beat. */
export type StepScene = SceneTimes & {
	kind: "step";
	text?: FilmWords;
	clip: FilmClip;
	/** The label in the recording. */
	box: AgentStepBox;
	/** What rises: the button around the label, the panel around its field, or the card that it is on. */
	lifts: "button" | "panel" | "card";
	/** When in the scene the button is pressed. Typing has no such moment. */
	press?: number;
	/** Which side the app is on. */
	side: "left" | "right";
};
/** The name, and the one thing to do next. */
export type EndScene = SceneTimes & {
	kind: "end";
	name: string;
	line?: FilmWords;
	link?: string;
	/** The index in the film's pictures. */
	icon?: number;
};

export type PlannedScene = SayScene | RevealScene | StepScene | EndScene;

export type FilmSource = {
	path: string;
	name: string;
	/** The part of the recording that shows, in shares. */
	crop: AgentStepBox;
};

export type FilmPlan = {
	width: number;
	height: number;
	fps: number;
	/** The number of pictures in the whole film. */
	frames: number;
	colors: FilmColors;
	sources: FilmSource[];
	/** Pictures as data URLs. */
	pictures: string[];
	scenes: PlannedScene[];
};

/** A sound at a moment of the film. */
export type Cue = {
	/** In seconds. */
	at: number;
	kind: "click" | "key" | "whoosh" | "impact" | "rise";
	/** How long a rise lasts. */
	length?: number;
};
export type Part = {
	/** In beats from the start. */
	from: number;
	to: number;
	/** What plays: only a pulse, everything but the kick, or all of it. */
	energy: "open" | "build" | "full" | "close";
};
export type Score = {
	seconds: number;
	/** Beats in a minute. */
	tempo: number;
	parts: Part[];
	cues: Cue[];
	/** Which of Showrun's own plays, if any. */
	music?: "on" | "calm";
};

/** The moment of a recording that a clip shows. */
export function momentOf({ moments }: FilmClip, at: number): number {
	const next = moments.findIndex((moment) => moment.at > at);
	if (next === 0) return moments[0].shows;
	if (next < 0) return moments[moments.length - 1].shows;
	const [from, to] = [moments[next - 1], moments[next]];
	return from.shows + ((at - from.at) / (to.at - from.at)) * (to.shows - from.shows);
}

/** The scene at a moment of the film. */
export function sceneAt(scenes: readonly PlannedScene[], at: number): PlannedScene {
	let found = scenes[0];
	for (const scene of scenes) if (scene.start <= at + 1e-6) found = scene;
	return found;
}

/** What the window that draws a film asks the main process. */
export type FilmApi = {
	/** The film, which of its pictures to draw, and what to play when it gets a sound. */
	plan(): Promise<{ plan: FilmPlan; frames: number[]; score?: Score }>;
	/** The sound as a WAV file. It comes before the pictures. */
	sound(wav: Uint8Array): Promise<void>;
	picture(index: number, picture: Uint8Array): Promise<void>;
	/** Says that all are drawn, or why not. */
	end(problem?: string): Promise<void>;
};
