import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { X11Connection } from "../../ipc/cursor/x11Connection";
import { createX11Letters, keyFor, keysymOf, splitForKeys } from "./x11Letters";

/** A keyboard with two letters per key. Keys 8 to 255; the first types a and A. */
function fakeServer(spare: number[]) {
	const keys = new Map<number, [number, number]>();
	for (let code = 8; code < 256; code++) keys.set(code, [0x61, 0x41]);
	for (const code of spare) keys.set(code, [0, 0]);
	const typed: string[] = [];
	let changes = 0;
	const connection: X11Connection = {
		root: 1,
		async ask(requests) {
			let at = 0;
			while (requests[at] === 100) {
				changes++;
				keys.set(requests[at + 4], [
					requests.readUInt32LE(at + 8),
					requests.readUInt32LE(at + 12),
				]);
				at += 4 * requests.readUInt16LE(at + 2);
			}
			const [first, count] = [requests[at + 4], requests[at + 5]];
			const answer = Buffer.alloc(32 + 8 * count);
			answer.set([1, 2]);
			for (let key = 0; key < count; key++) {
				const [alone, shifted] = keys.get(first + key)!;
				answer.writeUInt32LE(alone, 32 + 8 * key);
				answer.writeUInt32LE(shifted, 36 + 8 * key);
			}
			return answer;
		},
		close: vi.fn(),
	};
	return {
		keys,
		typed,
		changes: () => changes,
		connect: async () => connection,
		/** Types like xdotool: only what has a key. */
		async type(part: string) {
			const known = new Set([...keys.values()].flat());
			for (const letter of part)
				typed.push(letter < "\x80" || known.has(keysymOf(letter)) ? letter : "?");
		},
	};
}

describe("letters that aren't on the keyboard", () => {
	beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
	afterEach(() => void vi.useRealTimers());

	it("leaves plain text to the keyboard", async () => {
		const server = fakeServer([200, 201]);
		const typeLetters = createX11Letters(server.connect);
		expect(await typeLetters("Website\n", server.type)).toBe(false);
		expect(server.changes()).toBe(0);
	});

	it("says so when it can't help, before anything is typed", async () => {
		const full = fakeServer([200]);
		expect(await createX11Letters(full.connect)("Привет", full.type)).toBe(false);
		expect(await createX11Letters(async () => null)("Привет", full.type)).toBe(false);
		expect(full.typed).toEqual([]);
	});

	it("puts small and large letters on one key, as keyboards do", () => {
		expect(keyFor("É")).toEqual({ letters: "éÉ", alone: 0xe9, shifted: 0xc9 });
		expect(keyFor("ж")).toMatchObject({ alone: 0x1000436, shifted: 0x1000416 });
		for (const alone of ["ß", "語", "🎬"])
			expect(keyFor(alone)).toEqual({ letters: alone, alone: keysymOf(alone), shifted: 0 });
	});
});

describe("typing them", () => {
	const spare = [250, 251, 252, 253];

	it("gives back the keys, once slow apps have read them", async () => {
		const server = fakeServer(spare);
		const typeLetters = createX11Letters(server.connect);
		expect(await typeLetters("Éé 語!", server.type)).toBe(true);
		expect(server.typed.join("")).toBe("Éé 語!");
		expect(server.keys.get(250)).toEqual([0xe9, 0xc9]);
		// One is left for xdotool.
		expect(server.keys.get(253)).toEqual([0, 0]);
		await expect
			.poll(() => spare.map((code) => server.keys.get(code)), { timeout: 3000 })
			.toEqual(spare.map(() => [0, 0]));
	});

	it("takes turns when there are more letters than keys", async () => {
		const server = fakeServer(spare);
		const typeLetters = createX11Letters(server.connect);
		expect(await typeLetters("一二三四五", server.type)).toBe(true);
		expect(server.typed.join("")).toBe("一二三四五");
	});

	it("splits only where a new key is needed and none is left", () => {
		const has = (keysym: number) => keysym === keysymOf("я");
		const parts = splitForKeys("a жЖ я ё ж b ю", has, 2);
		expect(parts.map(({ text }) => text)).toEqual(["a жЖ я ё ж b ", "ю"]);
		expect(parts.map(({ keys }) => keys.length)).toEqual([2, 1]);
	});
});
