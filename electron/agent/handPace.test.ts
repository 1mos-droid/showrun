import { describe, expect, it, vi } from "vitest";
import { dragPath, glidePath, letterMs, travelMs, turnWheel, typeLetters } from "./handPace";

const SCREEN = { x: 0, y: 0, width: 1920, height: 1080 };
const sleep = () => vi.fn(async (_ms: number) => undefined);

describe("glidePath", () => {
	it("goes to the target at the pace of a hand and rests there", () => {
		const [from, to] = [
			{ x: 200, y: 800 },
			{ x: 1100, y: 300 },
		];
		const path = glidePath(from, to, [SCREEN]);
		expect(path.slice(-6)).toEqual(Array(6).fill(to));
		expect(path.length * 16).toBeGreaterThan(500);
		expect(path.length * 16).toBeLessThan(800);
		const steps = path.map((point, index) => {
			const last = path[index - 1] ?? from;
			return Math.hypot(point.x - last.x, point.y - last.y);
		});
		// Soft at both ends, and nowhere a jump.
		expect(steps[0]).toBeLessThan(5);
		expect(Math.max(...steps)).toBeLessThan(100);
		// A hand doesn't draw with a ruler.
		const middle = path[Math.floor((path.length - 5) / 2)];
		const straight = 800 - ((middle.x - 200) * 500) / 900;
		expect(Math.abs(middle.y - straight)).toBeGreaterThan(20);
	});

	it("stays on the screen", () => {
		const alongTheTop = glidePath({ x: 1800, y: 3 }, { x: 100, y: 3 }, [SCREEN]);
		for (const { x, y } of alongTheTop) {
			expect(x).toBeGreaterThanOrEqual(0);
			expect(y).toBeGreaterThanOrEqual(0);
		}
		const second = { ...SCREEN, x: 1920 };
		const across = glidePath({ x: 1800, y: 3 }, { x: 2400, y: 3 }, [SCREEN, second]);
		expect(across.every(({ y }) => y === 3)).toBe(true);
	});

	it("doesn't wait when the pointer is there already", () => {
		expect(glidePath({ x: 5, y: 5 }, { x: 5, y: 5 })).toEqual([{ x: 5, y: 5 }]);
	});

	it("takes longer for a longer way", () => {
		expect(travelMs(100)).toBeLessThan(travelMs(400));
		expect(travelMs(400)).toBeLessThan(travelMs(1600));
		expect(travelMs(4000)).toBeLessThan(1000);
	});
});

describe("dragPath", () => {
	it("goes straight", () => {
		const path = dragPath({ x: 100, y: 100 }, { x: 500, y: 300 });
		for (const { x, y } of path) expect(y - 100).toBeCloseTo((x - 100) / 2, -0.4);
		expect(path[path.length - 1]).toEqual({ x: 500, y: 300 });
	});
});

describe("typeLetters", () => {
	it("types a short text letter by letter", async () => {
		const typed: string[] = [];
		const pause = sleep();
		await typeLetters("Café 🎬\r\n", async (letters) => typed.push(letters), pause);
		expect(typed).toEqual(["C", "a", "f", "é", " ", "🎬", "\n"]);
		expect(pause.mock.calls).toEqual(Array(6).fill([60]));
	});

	it("is soon done with a long text", async () => {
		const text = "All work and no play. ".repeat(100);
		const typed: string[] = [];
		const pause = sleep();
		await typeLetters(text, async (letters) => typed.push(letters), pause);
		expect(typed.join("")).toBe(text);
		expect(pause.mock.calls.length * 60).toBeLessThanOrEqual(4000);
	});

	it("has nothing to do for no text", async () => {
		const type = vi.fn(async () => undefined);
		await typeLetters("", type, sleep());
		expect(type).not.toHaveBeenCalled();
	});
});

describe("letterMs", () => {
	it("gets shorter with the text, but not too short for an app", () => {
		expect(letterMs("Website")).toBe(60);
		expect(letterMs("x".repeat(160))).toBe(25);
		expect(letterMs("x".repeat(9000))).toBe(12);
		expect(letterMs("😀".repeat(160))).toBe(25);
	});
});

describe("turnWheel", () => {
	it.each([
		[0, 3],
		[0, -5],
		[2, 7],
		[-50, 50],
		[0, 1],
	])("turns by exactly %i and %i", async (dx, dy) => {
		const turns: number[][] = [];
		const pause = sleep();
		await turnWheel(dx, dy, async (x, y) => turns.push([x, y]), pause);
		const sum = (axis: number) => turns.reduce((total, turn) => total + turn[axis], 0);
		expect([sum(0), sum(1)]).toEqual([dx, dy]);
		expect(turns.length).toBeLessThanOrEqual(12);
		expect(turns.every(([x, y]) => x !== 0 || y !== 0)).toBe(true);
		expect(turns.every(([x, y]) => x * dx >= 0 && y * dy >= 0)).toBe(true);
	});

	it("doesn't turn for nothing", async () => {
		const turn = vi.fn(async () => undefined);
		await turnWheel(0, 0, turn, sleep());
		expect(turn).not.toHaveBeenCalled();
	});
});
