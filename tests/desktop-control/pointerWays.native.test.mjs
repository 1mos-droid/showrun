import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { bundle, root, runElectron, startTaskbook } from "./harness.mjs";

test("which way leaves the pointer out", { timeout: 90_000 }, async (t) => {
	const work = await mkdtemp(path.join(tmpdir(), "showrun-ways-"));
	const program = await bundle("pointerWays.ts", path.join(work, "ways.cjs"));
	const taskbook = await startTaskbook(work);
	t.after(taskbook.stop);
	await runElectron(
		program,
		{ WAYS: JSON.stringify({ root, work }) },
		{ profile: path.join(work, "ways-profile"), timeout: 70_000 },
	);
});
