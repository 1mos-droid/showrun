import { EventEmitter } from "node:events";
import type { NativeImage, WebContents } from "electron";
import { describe, expect, it, vi } from "vitest";
import type { TouchInput } from "../agentDemoScript";
import { createPhoneGlass } from "./phoneGlass";

// A page's drop-down list is a window of its own above the page: it has to be
// in the picture, and a finger has to reach it.

const picture = (name: string) => ({ name }) as unknown as NativeImage;

function standInPage() {
	const sent: string[] = [];
	const state = { under: "page", isDestroyed: false };
	const page = Object.assign(new EventEmitter(), {
		debugger: {
			sendCommand: async (method: string, params: { type: string; key?: string }) => {
				sent.push(
					[method.replace("Input.dispatch", ""), params.type, params.key].join(" "),
				);
			},
		},
		executeJavaScriptInIsolatedWorld: async () => state.under,
		sendInputEvent: ({ type, x, y }: { type: string; x: number; y: number }) => {
			sent.push(`${type} ${x},${y}`);
		},
		invalidate: vi.fn(),
		isDestroyed: () => state.isDestroyed,
		capturePage: async () => picture("page alone"),
	});
	const paint = (name: string) => page.emit("paint", {}, {}, picture(name));
	return {
		page: page as unknown as WebContents,
		sent,
		state,
		paint,
		invalidate: page.invalidate,
	};
}

const at = (x: number, y: number) => ({ x, y });
const start = (x: number, y: number): TouchInput => ({
	type: "touchStart",
	touchPoints: [at(x, y)],
});
const move = (x: number, y: number): TouchInput => ({ type: "touchMove", touchPoints: [at(x, y)] });
const end: TouchInput = { type: "touchEnd", touchPoints: [] };

describe("phone glass", () => {
	it("passes touches on to the page", async () => {
		const { page, sent } = standInPage();
		const glass = createPhoneGlass(page, () => undefined);
		for (const input of [start(10, 20), move(10, 30), end]) await glass.touch(input);
		expect(sent).toEqual([
			"TouchEvent touchStart ",
			"TouchEvent touchMove ",
			"TouchEvent touchEnd ",
		]);
	});

	it("chooses from an open list with a tap, and not from the page below it", async () => {
		const { page, sent, state } = standInPage();
		const glass = createPhoneGlass(page, () => undefined);
		state.under = "list";
		await glass.touch(start(60, 300));
		await glass.touch(end);
		expect(sent).toEqual(["mouseMove 60,300", "mouseDown 60,300", "mouseUp 60,300"]);
	});

	it.each([
		["up", 500, 200, "PageDown"],
		["down", 200, 500, "PageUp"],
	])("turns an open list's page when the finger swipes %s", async (_way, from, to, key) => {
		const { page, sent, state } = standInPage();
		const glass = createPhoneGlass(page, () => undefined);
		state.under = "list";
		for (const input of [start(60, from), move(60, to), end]) await glass.touch(input);
		expect(sent).toEqual([
			`mouseMove 60,${from}`,
			`KeyEvent rawKeyDown ${key}`,
			`KeyEvent keyUp ${key}`,
		]);
	});

	it("keeps the last picture while a list opens, which first paints a white sheet", async () => {
		const { page, state, paint, invalidate } = standInPage();
		const seen: unknown[] = [];
		const glass = createPhoneGlass(page, (image) => seen.push(image));
		paint("page");
		state.under = "opener";
		await glass.touch(start(60, 300));
		await glass.touch(end);
		paint("white sheet");
		expect(seen).toEqual([picture("page")]);
		// Once the list is there, the page is painted again.
		await vi.waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
		paint("list");
		expect(seen).toEqual([picture("page"), picture("list")]);
	});

	it("has an open list in the picture, and asks for a new frame without one", async () => {
		const { page, state, paint, invalidate } = standInPage();
		const glass = createPhoneGlass(page, () => undefined);
		paint("a new page, still empty");
		expect(await glass.picture()).toEqual(picture("page alone"));

		state.under = "list";
		invalidate.mockImplementation(() => queueMicrotask(() => paint("list")));
		expect(await glass.picture()).toEqual(picture("list"));
	});

	it("goes on when the page hangs", async () => {
		const { page, sent } = standInPage();
		page.executeJavaScriptInIsolatedWorld = () => new Promise(() => undefined);
		const glass = createPhoneGlass(page, () => undefined);
		await glass.touch(start(10, 20));
		expect(sent).toEqual(["TouchEvent touchStart "]);
	});
});
