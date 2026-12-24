import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { showSaveDialog } = vi.hoisted(() => ({ showSaveDialog: vi.fn() }));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "choose-script-"));
vi.mock("electron", () => ({
	app: { getPath: () => "/documents" },
	BrowserWindow: { fromWebContents: () => null },
	dialog: { showSaveDialog },
}));

import { chooseScriptFile, scriptNameFor } from "./chooseScriptFile";

const sender = {} as Electron.WebContents;
const project = "/projects/My demo (take 2).showrun";
const asked = () => showSaveDialog.mock.lastCall?.[0].defaultPath;

describe("where a script goes", () => {
	afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
	beforeEach(() => showSaveDialog.mockReset());

	it("has a name that is easy to type", () => {
		const names = ["My App (take 3)", "Über uns", "作業 デモ", "v2.1_final!", "…"];
		expect(names.map((name) => scriptNameFor(`/projects/${name}.showrun`))).toEqual([
			"my-app.yaml",
			"über-uns.yaml",
			"作業-デモ.yaml",
			"v2-1_final.yaml",
			"demo.yaml",
		]);
	});

	it("starts in the last folder, or beside the look that is open", async () => {
		showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: "" });
		expect(await chooseScriptFile(sender, project, "Where?")).toBeNull();
		expect(asked()).toBe(path.join("/documents", "my-demo.yaml"));

		const chosen = path.join(root, "tour.yml");
		showSaveDialog.mockResolvedValue({ canceled: false, filePath: chosen });
		expect(await chooseScriptFile(sender, project, "Where?")).toBe(chosen);
		await chooseScriptFile(sender, project, "Where?");
		expect(asked()).toBe(path.join(root, "my-demo.yaml"));

		fs.writeFileSync(path.join(root, "own.yml"), "steps: []");
		await chooseScriptFile(sender, path.join(root, "own.showrun"), "Where?");
		expect(asked()).toBe(path.join(root, "own.yml"));
	});

	it("adds the ending, but never replaces a file without asking", async () => {
		const plain = path.join(root, "plain");
		showSaveDialog.mockResolvedValue({ canceled: false, filePath: plain });
		expect(await chooseScriptFile(sender, project, "Where?")).toBe(`${plain}.yaml`);
		fs.writeFileSync(`${plain}.yaml`, "steps: []");
		await expect(chooseScriptFile(sender, project, "Where?")).rejects.toThrow(
			"plain.yaml is there already",
		);
	});
});
