import { describe, expect, it } from "vitest";
import type { TouchInput } from "../agentDemoScript";
import { phoneDevice } from "./devices";
import { type FingerEvent, LONG_PRESS_MS, PHONE_SCREEN, PhoneDesktop } from "./phoneDesktop";

const phone = phoneDevice("rounded-notch")!;

function standIn() {
	const touches: TouchInput[] = [];
	const typed: string[] = [];
	const fingers: FingerEvent[] = [];
	const slept: number[] = [];
	const sizes: unknown[] = [];
	const desktop = new PhoneDesktop(
		phone,
		{
			touch: async (input) => {
				touches.push(input);
			},
			capture: async () => ({
				isEmpty: () => false,
				resize: (size) => {
					sizes.push(size);
					return { toPNG: () => Buffer.from("png"), toJPEG: () => Buffer.from("jpeg") };
				},
			}),
			insertText: async (text) => {
				typed.push(text);
			},
			key: async (chord) => {
				typed.push(`<${chord.key}>`);
			},
		},
		(event) => fingers.push(event),
		async (ms) => {
			slept.push(ms);
		},
	);
	return { desktop, touches, typed, fingers, slept, sizes };
}

const kinds = (touches: TouchInput[]) => touches.map(({ type }) => type);

describe("PhoneDesktop", () => {
	it("has one screen, the phone's, in the page's points", async () => {
		const { desktop } = standIn();
		const screen = await desktop.monitor();
		expect(screen).toMatchObject({ name: PHONE_SCREEN, width: 390, height: 844, x: 0, y: 0 });
		await expect(desktop.monitor("eDP-1")).rejects.toThrow('called "phone"');
		expect(await desktop.windows()).toEqual([]);
		await expect(desktop.focusWindow()).rejects.toThrow("no windows");
	});

	it("takes screenshots at the size the agent's coordinates use", async () => {
		const { desktop, sizes } = standIn();
		const screen = await desktop.monitor();
		expect(String(await desktop.screenshot(screen, { scale: 0.5, format: "jpeg" }))).toBe(
			"jpeg",
		);
		expect(sizes).toEqual([{ width: 195, height: 422, quality: "best" }]);
	});

	it("moves the finger above the glass, then taps where it is", async () => {
		const { desktop, touches, fingers } = standIn();
		await desktop.moveTo({ x: 100, y: 200 });
		expect(touches).toEqual([]);
		expect(fingers.at(-1)).toEqual({ at: { x: 100, y: 200 }, kind: "move" });
		await desktop.click("left", 2);
		expect(kinds(touches)).toEqual(["touchStart", "touchEnd", "touchStart", "touchEnd"]);
		expect(touches[0].touchPoints).toEqual([{ x: 100, y: 200 }]);
		expect(fingers.filter(({ kind }) => kind === "click")).toHaveLength(2);
	});

	it("makes a right click a long press", async () => {
		const { desktop, touches, slept } = standIn();
		await desktop.click("right", 1);
		expect(kinds(touches)).toEqual(["touchStart", "touchEnd"]);
		expect(slept).toContain(LONG_PRESS_MS);
	});

	it("keeps the finger down while it drags, and stays on the screen", async () => {
		const { desktop, touches } = standIn();
		await desktop.drag({ x: 50, y: 700 }, { x: 900, y: 100 });
		expect(touches[0]).toEqual({ type: "touchStart", touchPoints: [{ x: 50, y: 700 }] });
		expect(touches.at(-1)?.type).toBe("touchEnd");
		const moves = touches.filter(({ type }) => type === "touchMove");
		expect(moves.length).toBeGreaterThan(5);
		expect(moves.at(-1)?.touchPoints).toEqual([{ x: 389, y: 100 }]);
	});

	it("swipes the page for the wheel, a hundred points a notch, without taps", async () => {
		const { desktop, touches, fingers } = standIn();
		await desktop.scroll(0, 6);
		expect(touches.filter(({ type }) => type === "touchStart")).toHaveLength(2);
		// The finger goes up to scroll down: six hundred points, and the slop of each stroke.
		let start = 0;
		let last = 0;
		let moved = 0;
		for (const { type, touchPoints } of touches) {
			if (type === "touchStart") start = touchPoints[0].y;
			if (type === "touchMove") last = touchPoints[0].y;
			if (type === "touchEnd") moved += start - last;
		}
		expect(Math.abs(moved - 630)).toBeLessThanOrEqual(3);
		expect(fingers.some(({ kind }) => kind !== "move")).toBe(false);
	});

	it("types letter by letter, and enter for a new line", async () => {
		const { desktop, typed } = standIn();
		await desktop.typeText("hi\nyo");
		expect(typed).toEqual(["h", "i", "<enter>", "y", "o"]);
		await desktop.pressKeys("ctrl+a");
		expect(typed.at(-1)).toBe("<a>");
	});
});
