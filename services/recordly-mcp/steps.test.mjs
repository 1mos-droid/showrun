import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { registerSteps } from "./steps.mjs";

function tools() {
	const calls = new Map();
	registerSteps({
		revision: z.literal("rev"),
		tool: (key, _, schema, run, readOnly = true) => {
			const call = (args) => run(z.strictObject(schema).parse({ revision: "rev", ...args }));
			calls.set(key, { call, readOnly });
		},
		send: async (request) => request,
	});
	return calls;
}

test("steps go to the open editor, and only reading them changes nothing", async () => {
	const calls = tools();
	assert.deepEqual(await calls.get("read_steps").call({}), {
		kind: "edit",
		revision: "rev",
		edit: { action: "steps", op: "read" },
	});
	assert.equal((await calls.get("cut_waiting_time").call({})).edit.op, "cut_waiting");
	assert.deepEqual((await calls.get("captions_from_notes").call({})).edit, {
		action: "steps",
		op: "captions",
		replaceExisting: false,
	});
	const changing = [...calls].filter(([, { readOnly }]) => !readOnly).map(([key]) => key);
	assert.deepEqual(changing, ["edit_steps", "cut_waiting_time", "captions_from_notes"]);
});

test("an agent can write notes, take them out, and name chapters", async () => {
	const { call } = tools().get("edit_steps");
	const notes = [
		{ id: "a", text: "  Every project begins here " },
		{ id: "b", text: "" },
	];
	const { edit } = await call({ notes, chapters: [{ title: "Begin", startsWith: "a" }] });
	assert.equal(edit.notes[0].text, "Every project begins here");
	assert.equal(edit.notes[1].text, "");
	assert.deepEqual((await call({ chapters: [] })).edit.chapters, []);
	assert.throws(() => call({ chapters: [{ title: " ", startsWith: "a" }] }));
	assert.throws(() => call({ chapters: [{ title: "Begin", atMs: 4000 }] }));
	assert.throws(() => call({ notes: [{ id: "a", text: "x".repeat(501) }] }));
});
