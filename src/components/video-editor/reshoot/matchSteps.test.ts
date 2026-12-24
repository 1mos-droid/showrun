import { describe, expect, it } from "vitest";
import type { AgentStep } from "../../../shared/agentSteps";
import { eventOf, matchSteps } from "./matchSteps";

let time = 0;
const step = (id: string, action: AgentStep["action"], rest: Partial<AgentStep> = {}) => {
	time += 1000;
	return { id, action, startMs: time, endMs: time + 500, ...rest } satisfies AgentStep;
};
const click = (id: string, label?: string, at?: [number, number]) =>
	step(id, "click", {
		...(label ? { label } : {}),
		...(at ? { at: { cx: at[0], cy: at[1] } } : {}),
	});

const ids = (before: AgentStep[], after: AgentStep[]) => {
	const { pairs, moved, removed, added } = matchSteps(before, after);
	return {
		pairs: pairs.map(({ before: a, after: b }) => `${a.id}=${b.id}`),
		moved: moved.map(({ before: a }) => a.id),
		removed: removed.map(({ id }) => id),
		added: added.map(({ id }) => id),
	};
};

describe("matchSteps", () => {
	it("knows the steps of a demo that was shot again, whatever they are called now", () => {
		const before = [click("a", "New project"), step("t", "type", { text: "A" }), click("b")];
		const after = [
			click("a", "Create project", [0.1, 0.9]),
			click("new", "Settings"),
			step("t", "type", { text: "Something else" }),
			// The person changed what this step does.
			step("b", "keys", { keys: "Enter" }),
		];
		expect(ids(before, after)).toEqual({
			pairs: ["a=a", "t=t", "b=b"],
			moved: [],
			removed: [],
			added: ["new"],
		});
	});

	it("keeps as much as possible in order, and says what moved", () => {
		const names = (list: string) => [...list].map((id) => click(id, `Button ${id}`));
		expect(ids(names("abcde"), names("eabcd"))).toEqual({
			pairs: ["a=a", "b=b", "c=c", "d=d"],
			moved: ["e"],
			removed: ["e"],
			added: ["e"],
		});
		expect(ids(names("abc"), names("ac"))).toMatchObject({ moved: [], removed: ["b"] });
	});

	it("compares what two separate takes do", () => {
		const before = [
			step("1", "chapter", { note: "Start" }),
			click("1-900", "New project", [0.9, 0.1]),
			step("2", "type", { text: "Website" }),
			click("3-4000", "Create", [0.5, 0.7]),
			click("4-6000", undefined, [0.2, 0.2]),
			step("5", "keys", { keys: "Ctrl+S" }),
		];
		const after = [
			click("1-700", "Search", [0.3, 0.1]),
			// On another place, and read with another case.
			click("2-1500", "NEW PROJECT", [0.1, 0.1]),
			step("x", "type", { text: "Webshop" }),
			// Renamed, at the same place.
			click("3-3000", "Add", [0.505, 0.7]),
			click("4-5000", undefined, [0.22, 0.2]),
			click("5-5500", undefined, [0.8, 0.8]),
			step("y", "keys", { keys: "Ctrl+Z" }),
		];
		expect(ids(before, after)).toEqual({
			pairs: ["1-900=2-1500", "2=x", "3-4000=3-3000", "4-6000=4-5000"],
			moved: [],
			removed: ["5"],
			added: ["1-700", "5-5500", "y"],
		});
	});

	it("doesn't trust one id that is the same by chance", () => {
		const before = [
			click("1-900", "Open", [0.1, 0.1]),
			click("2-1800", "Copy", [0.2, 0.1]),
			click("3-3000", "Paste", [0.3, 0.1]),
			click("4-4000", "Close", [0.4, 0.1]),
		];
		const after = [
			click("1-950", "Copy", [0.2, 0.1]),
			click("2-1800", "Paste", [0.3, 0.1]),
			click("3-3100", "Close", [0.4, 0.1]),
		];
		expect(ids(before, after).pairs).toEqual([
			"2-1800=1-950",
			"3-3000=2-1800",
			"4-4000=3-3100",
		]);
	});

	it("has nothing to pair in an empty take", () => {
		expect(ids([], [click("a")])).toMatchObject({ pairs: [], added: ["a"] });
		expect(ids([click("a")], [])).toMatchObject({ pairs: [], removed: ["a"] });
	});
});

describe("eventOf", () => {
	it("is the press for a click, and all of it for other steps", () => {
		const times = { startMs: 100, endMs: 900 };
		expect(eventOf({ id: "1", action: "click", ...times, pressMs: 400 })).toEqual({
			startMs: 400,
			endMs: 400,
		});
		expect(eventOf({ id: "1", action: "click", ...times })).toEqual({
			startMs: 900,
			endMs: 900,
		});
		expect(eventOf({ id: "1", action: "drag", ...times, pressMs: 400 })).toEqual({
			startMs: 400,
			endMs: 900,
		});
		expect(eventOf({ id: "1", action: "type", ...times })).toEqual(times);
		expect(eventOf({ id: "1", action: "chapter", ...times })).toBeNull();
	});
});
