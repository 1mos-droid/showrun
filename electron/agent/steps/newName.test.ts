import { expect, it } from "vitest";
import { type Drawn, readDrawn } from "./drawnScreen";
import { guessName, newNameOf } from "./newName";
import type { OldTake } from "./oldTake";

const area = { width: 640, height: 400 };
type Placed = [text: string, x: number, y: number];
const lines = (...labels: Placed[]) => {
	const drawn: Drawn = { labels: labels.map(([text, x, y]) => ({ text, x, y })) };
	return readDrawn(drawn);
};
const target = { label: "New project", at: { x: 540, y: 27 }, looks: [], size: area };
const before: Placed[] = [
	["Import", 380, 20],
	["New project", 490, 20],
	["Quarterly report", 40, 90],
];
const guess = (...now: Placed[]) => guessName(target, lines(...before), lines(...now), area);

it.each<[string, string | undefined, Placed[]]>([
	[
		"is in the old place",
		"Add",
		[
			["Import", 380, 20],
			["Add", 520, 20],
		],
	],
	// Its neighbour moved there. That one was called so before.
	[
		"has a word in common",
		"Create project",
		[
			["Import", 500, 20],
			["Create project", 20, 300],
		],
	],
	[
		"wins over a longer one",
		"Create project",
		[
			["Read all about how you create a project with others", 20, 200],
			["Create project", 20, 300],
		],
	],
	[
		"is the closer one of two",
		"Add project",
		[
			["Drop project", 20, 380],
			["Add project", 300, 60],
		],
	],
	[
		"is the only new one",
		"Start",
		[
			["Import", 500, 20],
			["Start", 20, 300],
			["8 of 9", 20, 380],
		],
	],
	[
		"could be any of several",
		undefined,
		[
			["Start", 20, 300],
			["Help", 20, 340],
		],
	],
	[
		"was only misread",
		undefined,
		[
			["Quarterly repart", 40, 90],
			["Import", 500, 20],
		],
	],
	["is an icon that looks like letters", undefined, [["Q", 535, 20]]],
	["is in another script", "新建", [["新建", 530, 20]]],
	["is gone without another", undefined, [["Import", 380, 20]]],
])("guesses a new name that %s", (_case, name, now) => {
	expect(guess(...now)).toBe(name);
});

it("has nothing to guess for an icon", () => {
	const { label: _, ...icon } = target;
	expect(guessName(icon, [], lines(["Add", 520, 20]), area)).toBeUndefined();
});

it("never guesses what another step was on, even when the last take is misread", async () => {
	const box = { x: 380, y: 20, width: 54, height: 14 };
	const step = (known: object) => ({ target: { looks: [], ...known }, screen: null as never });
	const old: OldTake = {
		steps: new Map([
			["add", step({ label: "New project", near: { text: "Import", ...box } })],
			["search", step({ label: "Search here", box })],
		]),
		labels: async () => lines(["Quarterly report", 40, 90]),
	};
	const now = (...labels: Placed[]) => ({
		edges: { ...area, data: new Uint8Array() } as never,
		read: async () => lines(...labels),
	});
	// Its neighbour moved to its place.
	const moved: Placed = ["Import", 520, 20];
	expect(await newNameOf(target, old, "add", now(moved))).toBeUndefined();
	const all = now(moved, ["Search here", 500, 40], ["Create project", 20, 300]);
	expect(await newNameOf(target, old, "add", all)).toBe("Create project");
});
