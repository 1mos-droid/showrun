import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { bundle, root, runElectron, startTaskbook } from "./harness.mjs";

// Moves the real pointer and types on the real desktop, so it only runs when asked:
// SHOWRUN_DESKTOP_CONTROL_TEST=1 node --test tests/desktop-control/desktopControl.native.test.mjs
// On Linux, give it a screen of its own: tests/desktop-control/on-hidden-screen.sh
// SHOWRUN_DESKTOP_CONTROL_OUT keeps the report, the log and the pictures.
test(
	"desktop control reaches a real app",
	{ skip: process.env.SHOWRUN_DESKTOP_CONTROL_TEST !== "1", timeout: 240_000 },
	async (t) => {
		const kept = process.env.SHOWRUN_DESKTOP_CONTROL_OUT;
		const out = kept
			? path.resolve(kept)
			: await mkdtemp(path.join(tmpdir(), "showrun-desktop-control-"));
		await mkdir(out, { recursive: true });
		const work = await mkdtemp(path.join(tmpdir(), "showrun-desktop-control-work-"));
		t.after(async () => {
			await rm(work, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
			if (!kept) await rm(out, { recursive: true, force: true });
		});
		const driver = await bundle("driver.ts", path.join(work, "driver.cjs"));
		const taskbook = await startTaskbook(work);
		t.after(taskbook.stop);
		await runElectron(
			driver,
			{ DRIVER: JSON.stringify({ log: taskbook.log, out, root }) },
			{ profile: path.join(work, "driver-profile"), timeout: 180_000 },
		);
		const failed = path.join(out, "failed.txt");
		assert.equal(existsSync(failed) ? await readFile(failed, "utf8") : "", "");
		for (const { name, ok, detail } of JSON.parse(
			await readFile(path.join(out, "report.json"), "utf8"),
		))
			await t.test(name, (t) => {
				if (detail) t.diagnostic(detail);
				assert.ok(ok, detail);
			});
	},
);
