import fs from "node:fs/promises";
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, type OpenDialogOptions, shell } from "electron";
import {
	type ExportFolderCommand,
	GUIDE_MAKER,
	GUIDE_PAGE,
	GUIDE_PICTURES,
	GUIDE_TEXT,
	type GuideFiles,
	isGuidePicture,
} from "../../../src/shared/exportFolder";
import { isTrustedRenderer } from "../../trustedRenderer";
import { plainResult } from "../plainResult";
import { approveUserPath } from "../utils";
import { writeDirectExport } from "./export";

// Exports that are several files, in a folder of their own.

/** Where the last one went. The next one most likely goes there, too. */
let lastParent: string | null = null;
/** Guides that were saved since Showrun started. Only these can be opened. */
const savedGuides = new Set<string>();

const isThere = (file: string) =>
	fs.lstat(file).then(
		() => true,
		(error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return false;
			throw error;
		},
	);

/** "Website guide", or "Website guide 2" when that is there already. */
export async function newFolder(parent: string, name: string): Promise<string> {
	for (let number = 1; ; number++) {
		const folder = path.join(parent, number > 1 ? `${name} ${number}` : name);
		if (!(await isThere(folder))) return folder;
	}
}

async function choose(
	sender: Electron.WebContents,
	{ name, title }: Extract<ExportFolderCommand, { do: "choose" }>,
): Promise<string | null> {
	// It becomes a folder inside of the one that gets chosen, and nowhere else.
	if (typeof name !== "string" || !name || name !== path.basename(name) || /^\.+$/.test(name))
		throw new Error("That isn't a name for a folder.");
	const window = BrowserWindow.fromWebContents(sender);
	const options: OpenDialogOptions = {
		title,
		// macOS doesn't show the title.
		message: title,
		defaultPath: lastParent ?? app.getPath("downloads"),
		properties: ["openDirectory", "createDirectory"],
	};
	const { canceled, filePaths } = window
		? await dialog.showOpenDialog(window, options)
		: await dialog.showOpenDialog(options);
	const [parent] = filePaths;
	if (canceled || !parent) return null;
	lastParent = parent;
	return newFolder(parent, name);
}

/** Makes room for a guide. Only one that Showrun wrote may be replaced. */
async function removeOldGuide(folder: string, kept: ReadonlySet<string>) {
	const [page, text] = [path.join(folder, GUIDE_PAGE), path.join(folder, GUIDE_TEXT)];
	if (!(await isThere(page)) && !(await isThere(text))) return;
	const written = await fs.readFile(page, "utf8").catch(() => "");
	if (!written.slice(0, 2000).includes(GUIDE_MAKER))
		throw new Error(`Showrun didn't write the guide in ${folder}. Choose another folder.`);
	const pictures = path.join(folder, GUIDE_PICTURES);
	for (const name of await fs.readdir(pictures).catch(() => []))
		if (isGuidePicture(name) && !kept.has(name))
			await fs.rm(path.join(pictures, name), { force: true });
}

export async function saveGuide(folder: string, { markdown, html, pictures }: GuideFiles) {
	if (typeof folder !== "string" || !path.isAbsolute(folder))
		throw new Error("Choose a folder for the guide.");
	if (
		typeof markdown !== "string" ||
		typeof html !== "string" ||
		!Array.isArray(pictures) ||
		!pictures.every(({ name, data }) => isGuidePicture(name) && typeof data === "string")
	)
		throw new Error("This guide can't be saved.");
	const page = path.join(folder, GUIDE_PAGE);
	await removeOldGuide(folder, new Set(pictures.map(({ name }) => name)));
	for (const { name, data } of pictures)
		await writeDirectExport(
			path.join(folder, GUIDE_PICTURES, name),
			Buffer.from(data, "base64"),
		);
	await writeDirectExport(path.join(folder, GUIDE_TEXT), markdown);
	await writeDirectExport(page, html);
	approveUserPath(page);
	savedGuides.add(page);
	return page;
}

async function run(sender: Electron.WebContents, command: ExportFolderCommand): Promise<unknown> {
	switch (command.do) {
		case "choose":
			return choose(sender, command);
		case "saveGuide":
			return saveGuide(command.folder, command.files);
		case "openGuide": {
			if (!savedGuides.has(command.page)) throw new Error("Save this guide first.");
			const problem = await shell.openPath(command.page);
			if (problem) throw new Error(problem);
		}
	}
}

export function registerExportFolderHandlers() {
	ipcMain.handle("export-folder", (event, command: ExportFolderCommand) => {
		if (!isTrustedRenderer(event)) throw new Error("Invalid renderer");
		return plainResult(() => run(event.sender, command));
	});
}
