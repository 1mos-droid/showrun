import { FAILSAFE_SCHEMA, load, YAMLException } from "js-yaml";
import type { AgentStepsTarget, PlannedStep } from "../../src/shared/agentSteps";
import { parseChord } from "../../src/shared/keyChord";
import { demoURL } from "../agentDemoNetwork";
import { FARTHEST_SCROLL as FARTHEST_ON_PAGE } from "../agentDemoScript";
import { PHONES } from "../phone/devices";
import { type Output, type OutputWords, readOutput, staysInside } from "./outputs";
import { readArea, readPlace, readScroll, readSize, readTime, ScriptError } from "./scriptValues";

// A demo as a short text file that people can read, change, and keep next to
// their app's code. It says what to record, what to do, and what to make of it.
// How the video looks is in a project beside it.

export type DemoScript = {
	/** What to record. Missing when that is the same as in the look's own recording. */
	record?: AgentStepsTarget;
	/** The project whose edits the video gets. */
	look?: string;
	steps: ScriptStep[];
	/** Missing when the script doesn't say. */
	outputs?: Output[];
};

export type ScriptStep = PlannedStep & {
	/** The name of private text, which someone gives when the script is played. */
	private?: string;
};

/** What someone else's script could do to the computer's memory ends here. */
const LARGEST_FILE = 256 * 1024;
const MOST_STEPS = 500;
/** The wheel's turns, and on a web page its pixels. */
const FARTHEST_SCROLL = { desktop: 50, web: FARTHEST_ON_PAGE };

type Words = Record<string, string | undefined>;

const isMap = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** A map of texts. An empty value is left as undefined. */
function readWords(value: Record<string, unknown>): Words {
	const words: Words = {};
	for (const [name, text] of Object.entries(value)) {
		if (text !== null && typeof text !== "string")
			throw new ScriptError(`"${name}" has to be a text.`);
		words[name] = text ?? undefined;
	}
	return words;
}

const quoted = (names: readonly string[]) => names.map((name) => `"${name}"`).join(", ");

function refuseOthers(words: object, known: readonly string[]) {
	for (const name of Object.keys(words))
		if (!known.includes(name))
			throw new ScriptError(
				`Showrun doesn't know "${name}" here. Possible: ${quoted(known)}.`,
			);
}

function need(words: Words, name: string, example: string): string {
	const text = words[name];
	if (!text) throw new ScriptError(`"${name}" needs a value, like "${name}: ${example}".`);
	return text;
}

/** The page that comes with Showrun, for trying things. */
const SAMPLE_PAGE = "recordly:demo";

/** Its own browser is for public pages, so that nobody's script reaches into a private network. */
function checkPage(url: string) {
	try {
		demoURL(url);
	} catch {
		throw new ScriptError(
			`"${url}" isn't the address of a public https page. For any other page, record your browser instead, like "window: My App".`,
		);
	}
}

/** A built-in phone, by its id or the name people see. */
function readPhone(said: string) {
	const wanted = said.trim().toLowerCase();
	const phone = PHONES.find(({ id, name }) => id === wanted || name.toLowerCase() === wanted);
	if (!phone)
		throw new ScriptError(
			`Showrun has no phone called "${said}". Possible: ${quoted(PHONES.map(({ id }) => id))}.`,
		);
	return phone;
}

function readRecord(value: unknown): AgentStepsTarget {
	if (value === "screen") return { kind: "screen", name: "" };
	if (!isMap(value))
		throw new ScriptError(
			'"record" says what to record: "screen", "window: My App" or "web: https://example.com".',
		);
	const words = readWords(value);
	const [kind, ...others] = ["window", "screen", "web"].filter((name) => name in words);
	if (!kind || others.length)
		throw new ScriptError('"record" needs one of "window", "screen" or "web".');
	const size = words.size ? { size: readSize(words.size) } : {};
	switch (kind) {
		case "window":
			refuseOthers(words, ["window", "app", "size"]);
			return {
				kind,
				title: need(words, "window", "My App"),
				...(words.app ? { app: words.app } : {}),
				...size,
			};
		case "screen": {
			refuseOthers(words, ["screen", "area"]);
			const { screen: name = "", area } = words;
			return { kind, name, ...(area ? { area: readArea(area) } : {}) };
		}
		default: {
			refuseOthers(words, ["web", "phone"]);
			const url = need(words, "web", "https://example.com");
			if (url !== SAMPLE_PAGE) checkPage(url);
			const phone = words.phone === undefined ? undefined : readPhone(words.phone);
			return { kind: "web", url, ...(phone ? { device: phone.id } : {}) };
		}
	}
}

const CLICKS = {
	click: {},
	// On a phone a click is a tap, so a script can say either.
	tap: {},
	"double click": { count: 2 },
	"right click": { button: "right" },
	"middle click": { button: "middle" },
} as const;

/** What each step can say about itself. */
const ON_SOMETHING = ["note", "near", "at", "element"];
const STEPS: Record<string, readonly string[]> = {
	click: ON_SOMETHING,
	tap: ON_SOMETHING,
	"double click": ON_SOMETHING,
	"right click": ON_SOMETHING,
	"middle click": ON_SOMETHING,
	"point at": ON_SOMETHING,
	drag: [...ON_SOMETHING, "to", "to element"],
	scroll: [...ON_SOMETHING, "over"],
	type: ["note", "at", "element"],
	"type private": ["note", "at", "element"],
	press: ["note"],
	wait: ["note"],
	"switch to": ["note", "app"],
	choose: ["note", "element"],
	open: ["note"],
	chapter: [],
};

export const PRIVATE_NAME = /^[a-z][a-z0-9 _-]{0,39}$/i;

/** What a step is on: a label, a place, or a page's element. */
function readTarget(words: Words, label?: string) {
	const { near, at, element } = words;
	return {
		...(label ? { label } : {}),
		...(near ? { nearText: near } : {}),
		...(at ? { at: readPlace(at) } : {}),
		...(element ? { selector: element } : {}),
	};
}

function readStep(value: unknown, id: string, isWeb: boolean): ScriptStep {
	const names = Object.keys(STEPS);
	if (!isMap(value))
		throw new ScriptError(
			`A step says what to do, like "click: Save". Possible: ${quoted(names)}.`,
		);
	const words = readWords(value);
	const verbs = Object.keys(words).filter((name) => name in STEPS);
	const [verb] = verbs;
	if (verbs.length > 1)
		throw new ScriptError(`${quoted(verbs)} are two steps. Begin each with "- ".`);
	if (!verb) {
		const [first = ""] = Object.keys(words);
		throw new ScriptError(
			`Showrun doesn't know the step "${first}". Possible: ${quoted(names)}.`,
		);
	}
	refuseOthers(words, [verb, ...STEPS[verb]]);
	const said = words[verb];
	const note = words.note ? { note: words.note } : {};
	const onSomething = (label = said) => {
		const target = readTarget(words, label);
		if (!label && !target.at && !target.selector)
			throw new ScriptError(
				`"${verb}" needs the text on what it is about, like "${verb}: Save", or a place, like "at: 40% 12%".`,
			);
		return target;
	};
	switch (verb) {
		case "chapter":
			return { id, action: "chapter", note: need(words, verb, "First steps") };
		case "point at":
			return { id, action: "move", ...onSomething(), ...note };
		case "drag": {
			const { to } = words;
			const element = words["to element"];
			if (!to && !element) throw new ScriptError('"drag" needs an end, like "to: 60% 40%".');
			return {
				id,
				action: "drag",
				...onSomething(),
				...(to ? { to: readPlace(to) } : {}),
				...(element ? { toSelector: element } : {}),
				...note,
			};
		}
		case "scroll":
			return {
				id,
				action: "scroll",
				...readScroll(
					need(words, verb, "down 3"),
					FARTHEST_SCROLL[isWeb ? "web" : "desktop"],
				),
				...readTarget(words, words.over),
				...note,
			};
		case "type":
			return {
				id,
				action: "type",
				text: need(words, verb, "Hello"),
				...readTarget(words),
				...note,
			};
		case "type private": {
			const name = need(words, verb, "password");
			if (!PRIVATE_NAME.test(name))
				throw new ScriptError(
					`"${name}" isn't a name for a private text. Use letters and numbers, like password.`,
				);
			return {
				id,
				action: "type",
				secret: true,
				private: name,
				...readTarget(words),
				...note,
			};
		}
		case "press": {
			const keys = need(words, verb, "Enter");
			try {
				parseChord(keys);
			} catch (error) {
				throw new ScriptError((error as Error).message);
			}
			return { id, action: "keys", keys, ...note };
		}
		case "wait":
			return { id, action: "wait", durationMs: readTime(need(words, verb, "1.5s")), ...note };
		case "switch to":
			return {
				id,
				action: "focus_window",
				window: {
					title: need(words, verb, "My App"),
					...(words.app ? { app: words.app } : {}),
				},
				...note,
			};
		case "choose":
			return {
				id,
				action: "select",
				value: need(words, verb, "Blue"),
				selector: need(words, "element", "#color"),
				...note,
			};
		case "open":
			return { id, action: "navigate", value: need(words, verb, "/pricing"), ...note };
		default:
			return {
				id,
				action: "click",
				...onSomething(),
				...CLICKS[verb as keyof typeof CLICKS],
				...note,
			};
	}
}

function readOutputs(value: unknown): Output[] {
	const list = Array.isArray(value) ? value : [value];
	return list.map((entry) => {
		const words = isMap(entry) ? readWords(entry) : { file: entry };
		if (typeof words.file !== "string" || !words.file)
			throw new ScriptError('An output is a file, like "demo.mp4".');
		staysInside(words.file);
		return readOutput(words as OutputWords);
	});
}

/** Adds to a problem where in the script it is. */
function inPart<T>(part: string, read: () => T): T {
	try {
		return read();
	} catch (error) {
		if (error instanceof ScriptError) throw new ScriptError(`${part}: ${error.message}`);
		throw error;
	}
}

/** Reads a script. Every problem says where it is and how to put it right. */
export function readDemoScript(content: string): DemoScript {
	if (content.length > LARGEST_FILE)
		throw new ScriptError("This file is too large for a script.");
	let value: unknown;
	try {
		// Every value is a text there, so that "007" and "yes" stay what they are.
		value = load(content, { schema: FAILSAFE_SCHEMA });
	} catch (error) {
		if (!(error instanceof YAMLException)) throw error;
		const { mark, reason } = error;
		throw new ScriptError(mark ? `Line ${mark.line + 1}: ${reason}.` : `${reason}.`);
	}
	if (!isMap(value)) throw new ScriptError('A script needs "steps:" with a list of what to do.');
	refuseOthers(value, ["record", "look", "steps", "outputs"]);
	const { look, steps } = value;
	if (look !== undefined) {
		if (typeof look !== "string" || !look)
			throw new ScriptError('"look" is a project next to the script, like demo.showrun.');
		inPart("look", () => staysInside(look));
	}
	const record =
		value.record === undefined ? undefined : inPart("record", () => readRecord(value.record));
	if (!record && !look)
		throw new ScriptError('A script needs "record:", which says what to record.');
	if (!Array.isArray(steps) || !steps.length)
		throw new ScriptError('A script needs "steps:" with a list of what to do.');
	if (steps.length > MOST_STEPS) throw new ScriptError(`A script can have ${MOST_STEPS} steps.`);
	return {
		...(record ? { record } : {}),
		...(look ? { look } : {}),
		steps: steps.map((step, index) =>
			inPart(`Step ${index + 1}`, () =>
				readStep(step, `script-${index + 1}`, !record || record.kind === "web"),
			),
		),
		...(value.outputs === undefined
			? {}
			: { outputs: inPart("outputs", () => readOutputs(value.outputs)) }),
	};
}
