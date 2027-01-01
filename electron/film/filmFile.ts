import type { AgentStepPoint } from "../../src/shared/agentSteps";
import type { FilmColors, FilmTone } from "../../src/shared/film";
import { staysInside } from "../script/outputs";
import { readPlace, ScriptError } from "../script/scriptValues";
import {
	inPart,
	isMap,
	need,
	quoted,
	readWords,
	readYaml,
	refuseOthers,
	type Words,
} from "../script/scriptWords";

// A launch film as a short text file, in the words of a demo script. People and
// agents change the same file. It says which moments of which demos to show,
// and what to say. Showrun knows the rest: the camera, the cuts and the music.

export type FilmScene = {
	/** What it looks like behind. Showrun changes it from scene to scene otherwise. */
	tone?: FilmTone;
	/** How long it lasts, in beats of the music. */
	beats?: number;
} & (
	| { do: "say"; text: string }
	| ({
			/** Shows the app from close by, then all of it. */
			do: "show";
			/** A step's label, a chapter, a time, "start" or "end". */
			when: string;
			/** What is beside it, where a label comes more than once. */
			near?: string;
			text?: string;
	  } & InDemo)
	| ({ do: "click"; label: string; near?: string; text?: string } & InDemo)
	/** What the pointer only went to, like a price. The panel around it rises. */
	| ({ do: "point at"; label: string; near?: string; text?: string } & InDemo)
	| ({ do: "type"; typed: string; text?: string } & InDemo)
	| { do: "end"; name: string; line?: string; link?: string; icon?: string }
);
type InDemo = {
	/** The project, next to the film. */
	demo: string;
	/** Which one, when a label comes more than once: 2 is the second. Otherwise the next one. */
	number?: number;
	/** Where it is, when it has no label. */
	at?: AgentStepPoint;
};

export type FilmFile = {
	/** "on" and "calm" are Showrun's own. Otherwise a sound file, or none. */
	music: "on" | "calm" | "none" | { file: string };
	/** Beats in a minute. */
	tempo: number;
	colors: FilmColors;
	scenes: FilmScene[];
};

export const USUAL_TEMPO = 124;
const CALM_TEMPO = 92;
const TEMPOS = [60, 180] as const;
export const USUAL_COLORS: FilmColors = { dark: "#0b0c10", light: "#f4f4f2", accent: "#2f6bff" };

const MOST_SCENES = 40;
/** From a flash to a long look. */
const BEATS = [2, 32] as const;
const LONGEST_TEXT = 120;

const TONES: readonly FilmTone[] = ["dark", "light", "accent"];
const ON_ALL = ["tone", "beats"];
const IN_DEMO = ["in", "text", ...ON_ALL];
const AT_STEP = ["at", "near", "number", ...IN_DEMO];
const SCENES: Record<FilmScene["do"], readonly string[]> = {
	say: ON_ALL,
	show: AT_STEP,
	click: AT_STEP,
	"point at": AT_STEP,
	type: IN_DEMO,
	end: ["line", "link", "icon", ...ON_ALL],
};

function readNumber(what: string, text: string, [from, to]: readonly [number, number]) {
	const value = Number(text);
	if (!/^\d+$/.test(text) || value < from || value > to)
		throw new ScriptError(`"${what}" is a whole number from ${from} to ${to}, not "${text}".`);
	return value;
}

function readLook(words: Words): Pick<FilmScene, "tone" | "beats"> {
	const { tone, beats } = words;
	if (tone !== undefined && !TONES.includes(tone as FilmTone))
		throw new ScriptError(`"${tone}" isn't a tone. Choose ${TONES.join(", ")}.`);
	return {
		...(tone ? { tone: tone as FilmTone } : {}),
		...(beats ? { beats: readNumber("beats", beats, BEATS) } : {}),
	};
}

function readFile(words: Words, name: string) {
	const file = words[name];
	if (file) inPart(name, () => staysInside(file));
	return file ? { [name]: file } : {};
}

function readScene(value: unknown, demo: string | undefined): FilmScene {
	const names = Object.keys(SCENES) as FilmScene["do"][];
	if (!isMap(value))
		throw new ScriptError(
			`A scene says what it shows, like "say: Ship it twice as fast". Possible: ${quoted(names)}.`,
		);
	const words = readWords(value);
	const verbs = names.filter((name) => name in words);
	const [verb] = verbs;
	if (verbs.length > 1)
		throw new ScriptError(`${quoted(verbs)} are two scenes. Begin each with "- ".`);
	if (!verb) {
		const [first = ""] = Object.keys(words);
		throw new ScriptError(
			`Showrun doesn't know the scene "${first}". Possible: ${quoted(names)}.`,
		);
	}
	refuseOthers(words, [verb, ...SCENES[verb]]);
	for (const name of [verb, "text", "line", "link"])
		if ((words[name]?.length ?? 0) > LONGEST_TEXT)
			throw new ScriptError(
				`"${name}" is too long to read in a film. Use ${LONGEST_TEXT} letters at most, and better a few words.`,
			);
	const look = readLook(words);
	const text = {
		...(words.near ? { near: words.near } : {}),
		...(words.text ? { text: words.text } : {}),
	};
	const inDemo = () => {
		const file = words.in ?? demo;
		if (!file)
			throw new ScriptError(
				'Which demo is this in? Write "in: demo.showrun" here, or "demo: demo.showrun" at the top for all scenes.',
			);
		inPart("in", () => staysInside(file));
		return {
			demo: file,
			...(words.at ? { at: readPlace(words.at) } : {}),
			...(words.number ? { number: readNumber("number", words.number, [1, 99]) } : {}),
		};
	};
	switch (verb) {
		case "say":
			return { do: verb, text: need(words, verb, "Ship it twice as fast"), ...look };
		case "show":
			return { do: verb, when: words.show || "start", ...inDemo(), ...text, ...look };
		case "click":
		case "point at":
			return { do: verb, label: need(words, verb, "Save"), ...inDemo(), ...text, ...look };
		case "type":
			return { do: verb, typed: need(words, verb, "Website"), ...inDemo(), ...text, ...look };
		case "end":
			return {
				do: verb,
				name: need(words, verb, "My App"),
				...(words.line ? { line: words.line } : {}),
				...(words.link ? { link: words.link } : {}),
				...readFile(words, "icon"),
				...look,
			};
	}
}

function readColors(value: unknown): FilmColors {
	if (value === undefined) return USUAL_COLORS;
	if (!isMap(value)) throw new ScriptError("Write colours like \"accent: '#2f6bff'\".");
	const words = readWords(value);
	refuseOthers(words, Object.keys(USUAL_COLORS));
	for (const [name, color] of Object.entries(words))
		if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color ?? ""))
			throw new ScriptError(
				`"${name}" needs a colour in quotes, like ${name}: '#2f6bff'. Without quotes, # begins a comment.`,
			);
	return { ...USUAL_COLORS, ...(words as Partial<FilmColors>) };
}

function readMusic(value: unknown): FilmFile["music"] {
	if (value === undefined || value === "on") return "on";
	if (value === "calm" || value === "none") return value;
	if (typeof value !== "string" || !/\.(mp3|m4a|aac|wav|flac|ogg|opus)$/i.test(value))
		throw new ScriptError(
			'"music" is "on", "calm", "none", or a sound file next to the film, like song.mp3.',
		);
	staysInside(value);
	return { file: value };
}

/** Reads a film. Every problem says where it is and how to put it right. */
export function readFilmFile(content: string): FilmFile {
	const value = readYaml(content, "film");
	if (!isMap(value)) throw new ScriptError('A film needs "scenes:" with a list of what to show.');
	refuseOthers(value, ["demo", "music", "tempo", "colors", "scenes"]);
	const { demo, tempo, scenes } = value;
	if (demo !== undefined && (typeof demo !== "string" || !demo))
		throw new ScriptError('"demo" is a project next to the film, like demo.showrun.');
	if (!Array.isArray(scenes) || !scenes.length)
		throw new ScriptError('A film needs "scenes:" with a list of what to show.');
	if (scenes.length > MOST_SCENES)
		throw new ScriptError(`A film can have ${MOST_SCENES} scenes.`);
	const music = inPart("music", () => readMusic(value.music));
	const usual = music === "calm" ? CALM_TEMPO : USUAL_TEMPO;
	return {
		music,
		tempo: tempo === undefined ? usual : readNumber("tempo", String(tempo), TEMPOS),
		colors: inPart("colors", () => readColors(value.colors)),
		scenes: scenes.map((scene, index) =>
			inPart(`Scene ${index + 1}`, () => readScene(scene, demo)),
		),
	};
}
