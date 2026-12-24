import { setTimeout as wait } from "node:timers/promises";
import { connectX11, type X11Connection } from "../../ipc/cursor/x11Connection";

// X11 only knows keys, so a letter that isn't on the keyboard needs a spare key
// that stands for it. xdotool uses one spare key and changes it for every letter.
// A slow app then looks the key up after the change, and the letter is lost. So
// here every letter gets a key of its own, before the first one is typed.

const FIRST_KEY = 8;
const KEYS = 248;
const GET_KEYS = 101;
const SET_KEYS = 100;
/** Until apps know about new keys, also slow ones. */
const NOTICE_MS = 250;
/** How long the letters keep their keys, for an app that reads them late. */
const LATE_MS = 1000;
/** One stays free for xdotool, in case it needs it. */
const KEPT_FREE = 1;

/** The number X11 has for a letter. */
export function keysymOf(letter: string) {
	const code = letter.codePointAt(0) ?? 0;
	return code < 0x100 ? code : 0x1000000 + code;
}

/** What a key types, alone and with Shift. */
type Key = { letters: string; alone: number; shifted: number };

export function keyFor(letter: string): Key {
	const [small, large] = [letter.toLowerCase(), letter.toUpperCase()];
	const isPair = small !== large && [...small].length === 1 && [...large].length === 1;
	return isPair
		? { letters: small + large, alone: keysymOf(small), shifted: keysymOf(large) }
		: { letters: letter, alone: keysymOf(letter), shifted: 0 };
}

/** Parts of a text that need no more than so many new keys each. */
export function splitForKeys(text: string, has: (keysym: number) => boolean, spare: number) {
	const parts: { text: string; keys: Key[] }[] = [{ text: "", keys: [] }];
	for (const letter of text) {
		let part = parts[parts.length - 1];
		const isKnown =
			letter < "\x80" ||
			has(keysymOf(letter)) ||
			part.keys.some(({ letters }) => letters.includes(letter));
		if (!isKnown) {
			if (part.keys.length === spare) {
				part = { text: "", keys: [] };
				parts.push(part);
			}
			part.keys.push(keyFor(letter));
		}
		part.text += letter;
	}
	return parts;
}

async function readKeys(x: X11Connection) {
	const answer = await x.ask(Buffer.from([GET_KEYS, 0, 2, 0, FIRST_KEY, KEYS, 0, 0]));
	if (!answer) return null;
	const perKey = answer[1];
	const known = new Set<number>();
	const spare: number[] = [];
	for (let key = 0; key < KEYS; key++) {
		let isSpare = true;
		for (let column = 0; column < perKey; column++) {
			const keysym = answer.readUInt32LE(32 + 4 * (key * perKey + column));
			if (!keysym) continue;
			isSpare = false;
			known.add(keysym);
		}
		if (isSpare) spare.push(FIRST_KEY + key);
	}
	return { known, spare };
}

/** Nothing on a key makes it a spare one again. */
async function setKeys(x: X11Connection, keys: [code: number, key?: Key][]) {
	const requests = keys.map(([code, key]) => {
		const request = Buffer.alloc(16);
		request.set([SET_KEYS, 1, 4, 0, code, 2]);
		request.writeUInt32LE(key?.alone ?? 0, 8);
		request.writeUInt32LE(key?.shifted ?? 0, 12);
		return request;
	});
	// Setting has no answer, so asking for one key tells that all of it is done.
	const last = Buffer.from([GET_KEYS, 0, 2, 0, FIRST_KEY, 1, 0, 0]);
	if (!(await x.ask(Buffer.concat([...requests, last]))))
		throw new Error("The X server refused the keys");
}

/** Types with `type` while every letter has its own key. */
export function createX11Letters(connect: () => Promise<X11Connection | null> = connectX11) {
	let given: number[] = [];
	let takingBack: NodeJS.Timeout | undefined;

	async function takeBack(x: X11Connection) {
		const codes = given;
		given = [];
		if (codes.length)
			await setKeys(
				x,
				codes.map((code) => [code]),
			);
	}

	async function takeBackLater() {
		const x = await connect();
		await (x && takeBack(x))?.catch(() => undefined);
		x?.close();
	}

	/** False when this X server can't do it, with nothing typed yet. */
	return async function typeLetters(text: string, type: (part: string) => Promise<void>) {
		// biome-ignore lint/suspicious/noControlCharactersInRegex: every keyboard has these.
		if (/^[\x00-\x7f]*$/.test(text)) return false;
		clearTimeout(takingBack);
		const x = await connect();
		if (!x) return false;
		try {
			let keys = await readKeys(x);
			if (!keys || keys.spare.length + given.length <= KEPT_FREE) return false;
			const { known } = keys;
			const parts = splitForKeys(
				text,
				(keysym) => known.has(keysym),
				keys.spare.length + given.length - KEPT_FREE,
			);
			for (const [index, part] of parts.entries()) {
				if (part.keys.length > keys.spare.length - KEPT_FREE) {
					// The letters before these may still be on their way.
					await wait(LATE_MS);
					await takeBack(x);
					keys = await readKeys(x);
					if (!keys) return index > 0;
				}
				const codes = keys.spare.splice(0, part.keys.length);
				given.push(...codes);
				await setKeys(
					x,
					codes.map((code, at) => [code, part.keys[at]]),
				);
				if (codes.length) await wait(NOTICE_MS);
				await type(part.text);
			}
			return true;
		} finally {
			x.close();
			takingBack = setTimeout(() => void takeBackLater(), LATE_MS);
			takingBack.unref();
		}
	};
}
