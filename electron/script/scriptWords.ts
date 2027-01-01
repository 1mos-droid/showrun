import { FAILSAFE_SCHEMA, load, YAMLException } from "js-yaml";
import { ScriptError } from "./scriptValues";

// Reads the files that people write by hand: demo scripts and films. Each
// problem says what is wrong in words that help to put it right.

/** What someone else's file could do to the computer's memory ends here. */
const LARGEST_FILE = 256 * 1024;

export type Words = Record<string, string | undefined>;

export const isMap = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** A map of texts. An empty value is left as undefined. */
export function readWords(value: Record<string, unknown>): Words {
	const words: Words = {};
	for (const [name, text] of Object.entries(value)) {
		if (text !== null && typeof text !== "string")
			throw new ScriptError(`"${name}" has to be a text.`);
		words[name] = text ?? undefined;
	}
	return words;
}

export const quoted = (names: readonly string[]) => names.map((name) => `"${name}"`).join(", ");

export function refuseOthers(words: object, known: readonly string[]) {
	for (const name of Object.keys(words))
		if (!known.includes(name))
			throw new ScriptError(
				`Showrun doesn't know "${name}" here. Possible: ${quoted(known)}.`,
			);
}

export function need(words: Words, name: string, example: string): string {
	const text = words[name];
	if (!text) throw new ScriptError(`"${name}" needs a value, like "${name}: ${example}".`);
	return text;
}

/** Adds to a problem where in the file it is. */
export function inPart<T>(part: string, read: () => T): T {
	try {
		return read();
	} catch (error) {
		if (error instanceof ScriptError) throw new ScriptError(`${part}: ${error.message}`);
		throw error;
	}
}

/** What a file says. Every value is a text there, so that "007" and "yes" stay what they are. */
export function readYaml(content: string, kind: "script" | "film"): unknown {
	if (content.length > LARGEST_FILE)
		throw new ScriptError(`This file is too large for a ${kind}.`);
	try {
		return load(content, { schema: FAILSAFE_SCHEMA });
	} catch (error) {
		if (!(error instanceof YAMLException)) throw error;
		const { mark, reason } = error;
		throw new ScriptError(mark ? `Line ${mark.line + 1}: ${reason}.` : `${reason}.`);
	}
}
