import type { AgentStep, AgentStepBox, AgentStepPoint } from "../../src/shared/agentSteps";
import type {
	Cue,
	FilmClip,
	FilmPlan,
	FilmSource,
	FilmTone,
	Part,
	PlannedScene,
	Score,
} from "../../src/shared/film";
import { readTime, ScriptError } from "../script/scriptValues";
import type { FilmFile, FilmScene } from "./filmFile";

// Puts a film on the beat: when each scene begins, which moments of the
// recordings it shows, and what the music does there. It reads no files.

/** A recording that a film takes its pictures from. */
export type Demo = {
	/** The project as the film names it. */
	file: string;
	videoPath: string;
	seconds: number;
	width: number;
	height: number;
	/** The part of the recording that the project shows, in shares. */
	crop: AgentStepBox;
	steps: AgentStep[];
};

export type PlannedFilm = {
	plan: FilmPlan;
	score: Score;
	/** What could look better, and how. */
	notes: string[];
};

export type FilmSize = { width: number; height: number; fps: number };

/** How many beats a scene lasts when the film doesn't say. Whole bars keep the music's pulse. */
const USUAL_BEATS: Record<FilmScene["do"], number> = {
	say: 4,
	show: 8,
	click: 4,
	"point at": 4,
	type: 4,
	end: 8,
};
const FEW_WORDS = 5;
/** A recording narrower than this looks soft from close by. */
const SHARP_WIDTH = 1600;
/** What a press did is worth seeing for this long. */
const AFTER_S = 1.3;

const wordsOf = (text: string) => text.trim().split(/\s+/).length;

/** Long enough to read, where the film doesn't say. */
export function beatsOf(scene: FilmScene): number {
	if (scene.beats) return scene.beats;
	const usual = USUAL_BEATS[scene.do];
	const text = scene.do === "end" ? undefined : scene.text;
	return text && scene.do !== "show" && wordsOf(text) > FEW_WORDS ? usual * 2 : usual;
}

/** What each scene looks like behind, so that no two in a row are the same. */
export function tonesOf(scenes: readonly FilmScene[]): FilmTone[] {
	const tones: FilmTone[] = [];
	for (const [index, scene] of scenes.entries()) {
		const last = tones[index - 1];
		const usual =
			scene.do === "end"
				? "dark"
				: scene.do === "type"
					? "accent"
					: last === "dark"
						? "light"
						: "dark";
		tones.push(scene.tone ?? usual);
	}
	return tones;
}

const same = (one: string | undefined, other: string) =>
	one?.trim().toLowerCase() === other.trim().toLowerCase();
const quotes = (texts: readonly string[]) => texts.map((text) => `"${text}"`).join(", ");

/** A place in the recording as a place in the part that the project shows. */
function inCrop(box: AgentStepBox, { file, crop }: Demo, name: string): AgentStepBox {
	const x = (box.x - crop.x) / crop.width;
	const y = (box.y - crop.y) / crop.height;
	const size = { width: box.width / crop.width, height: box.height / crop.height };
	if (x < -0.001 || y < -0.001 || x + size.width > 1.001 || y + size.height > 1.001)
		throw new ScriptError(`${name} is in a part of the picture that ${file} cuts away.`);
	return { x, y, ...size };
}

/** Whether a step is beside what a scene says, where a label comes more than once. */
const isNear = (step: AgentStep, near: string | undefined) => !near || same(step.near?.text, near);

/** The smallest box with both in it. */
function bothOf(one: AgentStepBox, other: AgentStepBox): AgentStepBox {
	const [x, y] = [Math.min(one.x, other.x), Math.min(one.y, other.y)];
	return {
		x,
		y,
		width: Math.max(one.x + one.width, other.x + other.width) - x,
		height: Math.max(one.y + one.height, other.y + other.height) - y,
	};
}

const around = ({ cx, cy }: AgentStepPoint): AgentStepBox => ({
	x: Math.max(0, cx - 0.03),
	y: Math.max(0, cy - 0.012),
	width: 0.06,
	height: 0.024,
});

/**
 * Finds the steps that scenes name. The same label twice means the next such step,
 * unless the scene says which one it is.
 */
function createFinder() {
	const last = new Map<string, number>();
	return (demo: Demo, name: string, fits: (step: AgentStep) => boolean, number?: number) => {
		const key = `${demo.file}\n${name.trim().toLowerCase()}`;
		const found = demo.steps.flatMap((step, index) => (fits(step) ? [index] : []));
		const index = number
			? found[number - 1]
			: (found.find((one) => one > (last.get(key) ?? -1)) ?? found[0]);
		if (index === undefined) return null;
		last.set(key, index);
		return { step: demo.steps[index], index };
	};
}

/**
 * Plays a part of a recording so that one moment of it falls on a moment of the
 * scene. Around that it runs at its own speed, as far as there is any.
 */
function clipAround(
	source: number,
	demo: Demo,
	{ moment, at, from, until }: { moment: number; at: number; from: number; until: number },
): FilmClip {
	const end = Math.max(moment, Math.min(until, demo.seconds - 0.05));
	return {
		source,
		moments: [
			{ at: 0, shows: Math.max(0, from, moment - at) },
			{ at, shows: moment },
			...(end > moment ? [{ at: at + end - moment, shows: end }] : []),
		],
	};
}

/** When something begins to show in the next step. Until then the last one has the screen. */
const nextStart = (demo: Demo, index: number) =>
	demo.steps.slice(index + 1).find(({ action }) => action !== "wait" && action !== "chapter")
		?.startMs;

export function planFilm(
	film: FilmFile,
	demos: readonly Demo[],
	size: FilmSize,
	icons: ReadonlyMap<string, string> = new Map(),
): PlannedFilm {
	const beat = 60 / film.tempo;
	const tones = tonesOf(film.scenes);
	const find = createFinder();
	const sources: FilmSource[] = demos.map(({ videoPath, file, crop }) => ({
		path: videoPath,
		name: file,
		crop,
	}));
	const pictures = [...icons.keys()];
	const notes: string[] = [];
	const scenes: PlannedScene[] = [];
	const cues: Cue[] = [];
	const closeUps = new Set<Demo>();
	let side: "left" | "right" = "left";
	let beats = 0;

	const demoOf = (file: string) => {
		const index = demos.findIndex((demo) => demo.file === file);
		if (index < 0) throw new Error(`${file} wasn't read.`);
		return { demo: demos[index], source: index };
	};
	const missing = (demo: Demo, what: string, names: (string | undefined)[]) => {
		const known = [...new Set(names.filter((name): name is string => Boolean(name)))];
		return new ScriptError(
			known.length
				? `${demo.file} has no ${what}. It has ${quotes(known)}.`
				: `${demo.file} has no ${what}, and no steps that a film can go by.`,
		);
	};

	function planScene(scene: FilmScene, index: number): PlannedScene {
		const length = beatsOf(scene) * beat;
		const times = { start: beats * beat, length, beat, tone: tones[index] };
		const text = "text" in scene && scene.text ? { text: scene.text } : {};
		switch (scene.do) {
			case "say":
				return { kind: "say", ...times, text: scene.text };
			case "end":
				return {
					kind: "end",
					...times,
					name: scene.name,
					...(scene.line ? { line: scene.line } : {}),
					...(scene.link ? { link: scene.link } : {}),
					...(scene.icon ? { icon: pictures.indexOf(scene.icon) } : {}),
				};
			case "show": {
				const { demo, source } = demoOf(scene.demo);
				const turn = Math.max(1, Math.round(beatsOf(scene) / 2)) * beat;
				const {
					from,
					until: ends = Number.POSITIVE_INFINITY,
					near: found,
				} = findMoment(demo, scene, length);
				const near = scene.at ? inCrop(around(scene.at), demo, "This place") : found;
				const first = Math.min(from, Math.max(0, demo.seconds - 0.1));
				const moments = [{ at: 0, shows: first }];
				const until = Math.min(demo.seconds - 0.05, first + length, ends);
				if (until > first) moments.push({ at: until - first, shows: until });
				closeUps.add(demo);
				return {
					kind: "reveal",
					...times,
					...text,
					turn,
					clip: { source, moments },
					...(near ? { near } : {}),
				};
			}
			case "click":
			case "point at": {
				const { demo, source } = demoOf(scene.demo);
				const isClick = scene.do === "click";
				const fitting = demo.steps.filter(
					({ action }) => action === "click" || (!isClick && action === "move"),
				);
				const found = find(
					demo,
					`${scene.do} ${scene.label} ${scene.near ?? ""}`,
					(step) =>
						fitting.includes(step) &&
						same(step.label, scene.label) &&
						isNear(step, scene.near),
					scene.number,
				);
				if (!found)
					throw missing(
						demo,
						`${isClick ? "click on" : "step at"} "${scene.label}"${scene.near ? ` near "${scene.near}"` : ""}${scene.number ? ` with number ${scene.number}` : ""}`,
						fitting.map(({ label }) => label),
					);
				const { step } = found;
				const box = scene.at
					? around(scene.at)
					: (step.box ?? (step.at && around(step.at)));
				if (!box)
					throw new ScriptError(
						`${demo.file} doesn't know where "${scene.label}" is. Add its place, like "at: 40% 12%".`,
					);
				side = side === "left" ? "right" : "left";
				closeUps.add(demo);
				const close = { kind: "step", ...times, ...text, side } as const;
				// What a button belongs to says more than the button, like the name beside "Choose".
				const beside = scene.near && !scene.at ? step.near?.box : undefined;
				const place = inCrop(beside ? bothOf(box, beside) : box, demo, `"${scene.label}"`);
				if (!isClick) {
					// The pointer has arrived, and nothing else happened yet.
					const from = Math.min(step.endMs / 1000, demo.seconds - 0.1);
					const next = nextStart(demo, found.index);
					const until = Math.max(
						from,
						Math.min(
							from + length,
							demo.seconds - 0.05,
							next ? next / 1000 : Number.POSITIVE_INFINITY,
						),
					);
					return {
						...close,
						lifts: "card",
						box: place,
						clip: {
							source,
							moments: [
								{ at: 0, shows: from },
								...(until > from ? [{ at: until - from, shows: until }] : []),
							],
						},
					};
				}
				const moment = (step.pressMs ?? step.startMs) / 1000;
				const press = Math.floor(beatsOf(scene) / 2) * beat;
				const before = demo.steps[found.index - 1]?.endMs ?? 0;
				const next = nextStart(demo, found.index);
				cues.push({ at: times.start + press, kind: "click" });
				return {
					...close,
					lifts: beside ? "card" : "button",
					box: place,
					press,
					clip: clipAround(source, demo, {
						moment,
						at: press,
						from: Math.min(before / 1000, moment - 0.1),
						until: Math.min(
							moment + AFTER_S,
							next ? next / 1000 + 0.2 : Number.POSITIVE_INFINITY,
						),
					}),
				};
			}
			case "type": {
				const { demo, source } = demoOf(scene.demo);
				const typing = demo.steps.filter(
					({ action, secret }) => action === "type" && !secret,
				);
				const found = find(
					demo,
					scene.typed,
					(step) =>
						step.action === "type" && !step.secret && same(step.text, scene.typed),
				);
				if (!found)
					throw missing(
						demo,
						`typing of "${scene.typed}"`,
						typing.map(({ text: one }) => one),
					);
				const { step } = found;
				const box = step.typedAt ?? (step.at && around(step.at));
				if (!box)
					throw new ScriptError(
						`${demo.file} doesn't know where "${scene.typed}" was typed, so it can't be shown from close by.`,
					);
				side = side === "left" ? "right" : "left";
				closeUps.add(demo);
				// Typing takes the time between two beats, whatever it took.
				const [from, until] = [beat * 0.75, beat * (beatsOf(scene) * 0.6)];
				const letters = Math.min(12, step.text?.length ?? 0);
				for (let letter = 0; letter < letters; letter++)
					cues.push({
						at: times.start + from + ((until - from) * (letter + 0.5)) / letters,
						kind: "key",
					});
				const [begins, ends] = [step.startMs / 1000, step.endMs / 1000];
				const settles = Math.min(demo.seconds - 0.05, ends + 0.35);
				return {
					kind: "step",
					...times,
					...text,
					side,
					lifts: "panel",
					box: inCrop(box, demo, `"${scene.typed}"`),
					clip: {
						source,
						moments: [
							{ at: 0, shows: Math.max(0, begins - 0.1) },
							{ at: from, shows: begins },
							{ at: until, shows: Math.max(begins, ends) },
							{ at: until + 0.35, shows: Math.max(begins, settles) },
						],
					},
				};
			}
		}
	}

	/** When a "show" begins in its recording, and what the camera looks at first. */
	function findMoment(
		demo: Demo,
		{ when, near, number }: { when: string; near?: string; number?: number },
		length: number,
	): { from: number; until?: number; near?: AgentStepBox } {
		// Before anything happens, and after everything has.
		const does = demo.steps.filter(({ action }) => action !== "chapter" && action !== "wait");
		if (same(when, "start")) return { from: 0.1, until: (does[0]?.startMs ?? 1e9) / 1000 };
		if (same(when, "end"))
			return {
				from: Math.max(
					0,
					demo.seconds - length,
					(does[does.length - 1]?.endMs ?? 0) / 1000 + 0.3,
				),
			};
		if (/^\d/.test(when)) {
			const from = readTime(when) / 1000;
			if (from >= demo.seconds)
				throw new ScriptError(
					`${demo.file} is only ${demo.seconds.toFixed(1)} seconds long, so it has nothing at ${when}.`,
				);
			return { from };
		}
		// A chapter often has the name of its first button.
		const found =
			find(
				demo,
				`show ${when} ${near ?? ""}`,
				(step) => same(step.label, when) && isNear(step, near),
				number,
			) ??
			find(
				demo,
				`show ${when}`,
				({ action, note }) => action === "chapter" && same(note, when),
			);
		if (!found)
			throw missing(
				demo,
				`step "${when}"`,
				demo.steps.map(({ action, label, note }) => (action === "chapter" ? note : label)),
			);
		const { step } = found;
		const box = step.box ?? (step.at && around(step.at));
		return {
			from: Math.max(0, step.startMs / 1000 - 0.3),
			...(box ? { near: inCrop(box, demo, `"${when}"`) } : {}),
		};
	}

	for (const [index, scene] of film.scenes.entries()) {
		const planned = planAt(index, () => planScene(scene, index));
		if (index) cues.push({ at: planned.start, kind: "whoosh" });
		scenes.push(planned);
		beats += beatsOf(scene);
	}
	for (const demo of closeUps)
		if (demo.width * demo.crop.width < SHARP_WIDTH)
			notes.push(
				`${demo.file} is only ${Math.round(demo.width * demo.crop.width)} pixels wide, so it looks soft from close by. Record your app larger, at ${SHARP_WIDTH} pixels or more.`,
			);

	const seconds = beats * beat;
	const parts = partsOf(scenes, beat, beats, cues);
	return {
		notes,
		plan: {
			...size,
			frames: Math.round(seconds * size.fps),
			colors: film.colors,
			sources,
			pictures: [...icons.values()],
			scenes,
		},
		score: {
			seconds,
			tempo: film.tempo,
			parts,
			cues,
			...(film.music === "on" || film.music === "calm" ? { music: film.music } : {}),
		},
	};
}

function planAt<T>(index: number, plan: () => T): T {
	try {
		return plan();
	} catch (error) {
		if (error instanceof ScriptError)
			throw new ScriptError(`Scene ${index + 1}: ${error.message}`);
		throw error;
	}
}

/**
 * What the music does. It opens with the first words, builds up, and lands when
 * the app is there as a whole. Before every other look at the app it takes a
 * breath, and the last chord is for the name.
 */
function partsOf(
	scenes: readonly PlannedScene[],
	beat: number,
	beats: number,
	cues: Cue[],
): Part[] {
	const at = (seconds: number) => Math.round(seconds / beat);
	const last = scenes[scenes.length - 1];
	const close = last.kind === "end" ? at(last.start) : beats;
	const apps = scenes.filter((scene) => scene.kind !== "say" && scene.kind !== "end");
	const shows = scenes.filter((scene) => scene.kind === "reveal");
	const [first] = apps;
	const drop = Math.min(
		close,
		!first
			? Math.min(8, close)
			: first.kind === "reveal"
				? at(first.start + first.turn)
				: at(first.start),
	);
	const parts: Part[] = [];
	const add = (from: number, to: number, energy: Part["energy"]) => {
		if (to > from) parts.push({ from, to, energy });
	};
	const opening = scenes[0].kind === "say" ? Math.min(at(scenes[0].length), drop) : 0;
	add(0, opening, "open");
	add(opening, drop, "build");
	const land = (when: number, rise: number) => {
		cues.push({ at: when * beat, kind: "impact" });
		if (rise > 0) cues.push({ at: when * beat, kind: "rise", length: rise * beat });
	};
	if (drop > 0 && drop < close) land(drop, Math.min(6, drop));
	let from = drop;
	for (const show of shows) {
		const [start, turn] = [at(show.start), at(show.start + show.turn)];
		if (start <= drop || turn >= close) continue;
		add(from, start, "full");
		add(start, turn, "build");
		land(turn, turn - start);
		from = turn;
	}
	add(from, close, "full");
	if (close < beats) {
		land(close, 2);
		add(close, beats, "close");
	}
	return parts;
}
