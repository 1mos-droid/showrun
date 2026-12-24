import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GUIDE_MAKER, type GuideFiles } from "../../../src/shared/exportFolder";

vi.mock("electron", () => ({
	app: { getAppPath: () => process.cwd(), getPath: () => process.cwd(), isPackaged: false },
	BrowserWindow: { fromWebContents: () => null },
	dialog: { showOpenDialog: vi.fn() },
	ipcMain: { handle: vi.fn(), on: vi.fn() },
	powerSaveBlocker: { isStarted: () => true, start: () => 1, stop: vi.fn() },
	shell: { openPath: vi.fn() },
}));

import { newFolder, saveGuide } from "./exportFolder";

let parent: string;
beforeEach(async () => {
	parent = await fs.mkdtemp(path.join(os.tmpdir(), "showrun-guide-"));
});
afterEach(() => fs.rm(parent, { recursive: true, force: true }));

const picture = (name: string, content = name) => ({
	name,
	width: 16,
	height: 9,
	data: Buffer.from(content).toString("base64"),
});
const guide = (...names: string[]): GuideFiles => ({
	markdown: "# Website",
	html: `<!doctype html><head>${GUIDE_MAKER}</head>`,
	pictures: names.map((name) => picture(name)),
});
const listOf = async (folder: string) => (await fs.readdir(folder)).sort();

describe("folders of an export", () => {
	it("gets a name that is still free, also when it has a dot", async () => {
		const wanted = path.join(parent, "Website 2.0 guide");
		expect(await newFolder(parent, "Website 2.0 guide")).toBe(wanted);
		await fs.mkdir(wanted);
		expect(await newFolder(parent, "Website 2.0 guide")).toBe(`${wanted} 2`);
		await fs.writeFile(`${wanted} 2`, "");
		expect(await newFolder(parent, "Website 2.0 guide")).toBe(`${wanted} 3`);
	});
});

describe("saving a guide", () => {
	it("writes the page, the text and the pictures", async () => {
		const folder = path.join(parent, "docs", "guide");
		const page = await saveGuide(folder, guide("step-01.jpg", "result.jpg"));
		expect(page).toBe(path.join(folder, "guide.html"));
		expect(await listOf(folder)).toEqual(["guide.html", "guide.md", "images"]);
		expect(await listOf(path.join(folder, "images"))).toEqual(["result.jpg", "step-01.jpg"]);
		expect(await fs.readFile(path.join(folder, "images", "step-01.jpg"), "utf8")).toBe(
			"step-01.jpg",
		);
	});

	it("replaces an older guide and leaves files alone that aren't from it", async () => {
		const folder = path.join(parent, "guide");
		await saveGuide(folder, guide("step-01.jpg", "step-02.jpg", "result.jpg"));
		await fs.writeFile(path.join(folder, "images", "logo.jpg"), "mine");
		await saveGuide(folder, {
			...guide("result.jpg"),
			pictures: [picture("step-01.jpg", "new"), picture("result.jpg")],
		});
		const images = path.join(folder, "images");
		expect(await listOf(images)).toEqual(["logo.jpg", "result.jpg", "step-01.jpg"]);
		expect(await fs.readFile(path.join(images, "step-01.jpg"), "utf8")).toBe("new");
	});

	it.each([
		["guide.html", "<html>mine</html>"],
		["guide.md", "# Mine"],
	])("never replaces a %s that somebody else wrote", async (name, content) => {
		await fs.mkdir(path.join(parent, "images"));
		await fs.writeFile(path.join(parent, name), content);
		await fs.writeFile(path.join(parent, "images", "step-02.jpg"), "mine");
		await expect(saveGuide(parent, guide("step-01.jpg"))).rejects.toThrow(
			"Showrun didn't write the guide",
		);
		expect(await listOf(parent)).toEqual([name, "images"].sort());
		expect(await fs.readFile(path.join(parent, name), "utf8")).toBe(content);
		expect(await listOf(path.join(parent, "images"))).toEqual(["step-02.jpg"]);
	});

	it("only writes inside of its folder", async () => {
		await expect(saveGuide("guide", guide("step-01.jpg"))).rejects.toThrow("Choose a folder");
		await expect(saveGuide(parent, guide("../step-01.jpg"))).rejects.toThrow("can't be saved");
		expect(await listOf(parent)).toEqual([]);
	});
});
