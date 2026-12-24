import type { AgentStepPoint, AgentStepsTarget } from "../../src/shared/agentSteps";

// The small values in a demo script, each written the way one would say it:
// "1.5s", "40% 12%", "960x640", "down 3".

/** Something in a script that Showrun can't make sense of. Says where it is. */
export class ScriptError extends Error {}

const NUMBER = "\\d+(?:\\.\\d+)?";
/** Without the zeros at the end. */
const round = (value: number, digits: number) => String(Number(value.toFixed(digits)));

export function readPlace(text: string): AgentStepPoint {
	const found = new RegExp(`^(${NUMBER})%[\\s,]+(${NUMBER})%$`).exec(text);
	const share = (percent: string) => Number((Number(percent) / 100).toFixed(6));
	const [cx, cy] = found ? [share(found[1]), share(found[2])] : [2, 2];
	if (cx > 1 || cy > 1)
		throw new ScriptError(
			`"${text}" isn't a place. Write how far it is from the left and from the top, like 40% 12%.`,
		);
	return { cx, cy };
}

export const writePlace = ({ cx, cy }: AgentStepPoint) =>
	`${round(cx * 100, 2)}% ${round(cy * 100, 2)}%`;

export function readSize(text: string): { width: number; height: number } {
	const found = /^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i.exec(text);
	if (!found) throw new ScriptError(`"${text}" isn't a size. Write it like 1280x720.`);
	return { width: Number(found[1]), height: Number(found[2]) };
}

export const writeSize = ({ width, height }: { width: number; height: number }) =>
	`${Math.round(width)}x${Math.round(height)}`;

type Area = NonNullable<Extract<AgentStepsTarget, { kind: "screen" }>["area"]>;

/** "1280x720 at 100,80" */
export function readArea(text: string): Area {
	const [size, corner] = text.split(/\s+at\s+/);
	const found = /^(\d{1,5})\s*,\s*(\d{1,5})$/.exec(corner ?? "");
	if (!found)
		throw new ScriptError(
			`"${text}" isn't a part of the screen. Write its size and its top left corner, like 1280x720 at 100,80.`,
		);
	return { x: Number(found[1]), y: Number(found[2]), ...readSize(size) };
}

export const writeArea = (area: Area) =>
	`${writeSize(area)} at ${Math.round(area.x)},${Math.round(area.y)}`;

const LONGEST_WAIT_MS = 5 * 60_000;

/** Milliseconds. A number alone means seconds. */
export function readTime(text: string): number {
	const found = new RegExp(`^(${NUMBER})\\s*(ms|s|)$`).exec(text);
	if (!found) throw new ScriptError(`"${text}" isn't a time. Write it like 1.5s or 800ms.`);
	const ms = Math.round(Number(found[1]) * (found[2] === "ms" ? 1 : 1000));
	if (ms > LONGEST_WAIT_MS)
		throw new ScriptError(`"${text}" is too long. The longest wait is 5 minutes.`);
	return ms;
}

export const writeTime = (ms: number) =>
	ms < 1000 ? `${Math.round(ms)}ms` : `${round(ms / 1000, 1)}s`;

const DIRECTIONS = {
	down: { dx: 0, dy: 1 },
	up: { dx: 0, dy: -1 },
	right: { dx: 1, dy: 0 },
	left: { dx: -1, dy: 0 },
} as const;

/** "down 3", or both ways: "down 3 right 1". One turn of the wheel when it says no number. */
export function readScroll(text: string, most: number): { dx: number; dy: number } {
	const words = text
		.toLowerCase()
		.split(/[\s,]+/)
		.filter(Boolean);
	const by = { dx: 0, dy: 0 };
	let isRight = words.length > 0;
	for (let i = 0; i < words.length; i++) {
		const way = DIRECTIONS[words[i] as keyof typeof DIRECTIONS];
		const hasNumber = new RegExp(`^${NUMBER}$`).test(words[i + 1] ?? "");
		if (!way) isRight = false;
		else {
			const turns = hasNumber ? Number(words[i + 1]) : 1;
			by.dx += way.dx * turns;
			by.dy += way.dy * turns;
		}
		if (hasNumber) i++;
	}
	if (!isRight)
		throw new ScriptError(`"${text}" isn't a way to scroll. Write it like down 3 or up 2.`);
	if (Math.abs(by.dx) > most || Math.abs(by.dy) > most)
		throw new ScriptError(`"${text}" is too far. The most at once is ${most}.`);
	return by;
}

export function writeScroll({ dx = 0, dy = 0 }: { dx?: number; dy?: number }): string {
	const way = (by: number, more: string, less: string) =>
		by ? [`${by > 0 ? more : less} ${round(Math.abs(by), 2)}`] : [];
	return [...way(dy, "down", "up"), ...way(dx, "right", "left")].join(" ") || "down 0";
}
