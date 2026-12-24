import { expect, it } from "vitest";
import { newStepId, readAgentSteps } from "./agentSteps";
import type { ReshootNote } from "./reshootReport";
import { REPORT_SENTENCES, sayReshootNote } from "./reshootWords";

const catalogs = import.meta.glob<Record<string, string>>("../i18n/locales/*/reshoot.json", {
	eager: true,
	import: "default",
});
const click = { id: newStepId(), action: "click", label: "Save" } as const;

it("has the same English sentences in the locale file", () => {
	expect(catalogs["../i18n/locales/en/reshoot.json"]).toEqual(REPORT_SENTENCES);
});

it("says a line in another language, steps included", () => {
	const german: Record<string, string> = {
		"reshoot.stepGone": "Dieser Schritt ist weg: {{step}}.",
		"steps.clickLabel": "Auf „{{label}}“ klicken",
	};
	const t = (key: string, english: string, vars: Record<string, string | number> = {}) =>
		(german[key] ?? english).replace(/\{\{(\w+)\}\}/g, (_, name) => String(vars[name]));
	const note = { key: "stepGone", steps: { step: click }, text: "" };
	expect(sayReshootNote(note)).toBe("This step is gone: Click “Save”.");
	expect(sayReshootNote(note, t)).toBe("Dieser Schritt ist weg: Auf „Save“ klicken.");
});

it("counts, and keeps the text of a line that it doesn't know", () => {
	const zooms = (count: number) =>
		sayReshootNote({ key: "zoomsMoved", vars: { count }, text: "" });
	expect(zooms(1)).toBe("A zoom moved with its button.");
	expect(zooms(3)).toBe("3 zooms moved with their buttons.");
	expect(sayReshootNote({ key: "fromTheFuture", text: "Something new." })).toBe("Something new.");
});

it("keeps what a line is made of in the steps file", () => {
	const notes: ReshootNote[] = [
		{ about: "steps", text: "…", key: "stepGone", steps: { step: click }, atMs: 40 },
		{ about: "zoom", text: "…", key: "zoomsMoved", vars: { count: 2 }, check: true },
	];
	const reshot = { from: "Demo", notes, lengthMs: { before: 1, after: 2 } };
	const read = (value: object) =>
		readAgentSteps({ version: 2, steps: [], reshot: value })?.reshot;
	expect(read(reshot)).toEqual(reshot);
	// Someone may have edited the file by hand.
	const broken = [{ ...notes[0], steps: { step: { action: "dance" } }, vars: { count: {} } }];
	expect(read({ ...reshot, notes: broken })?.notes).toEqual([
		{ about: "steps", text: "…", key: "stepGone", atMs: 40 },
	]);
});
