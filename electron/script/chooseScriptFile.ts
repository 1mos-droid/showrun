import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, dialog, type SaveDialogOptions } from "electron";
import { splitTakeName } from "../../src/shared/takeName";

// Where a demo script goes. It is most useful beside the code of the app it shows.

/** Where the last one went. The next one most likely goes there, too. */
let lastFolder: string | null = null;

/** "My app (take 3).showrun" makes my-app.yaml, which is easy to type. */
export function scriptNameFor(projectPath: string): string {
	const { demo } = splitTakeName(path.parse(projectPath).name);
	const name = demo
		.normalize("NFC")
		.toLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}_]+/gu, "-")
		.replace(/^-+|-+$/g, "");
	return `${name || "demo"}.yaml`;
}

/** The script that this project is the look of, if it is one. */
export function scriptOfLook(projectPath: string): string | null {
	const { dir, name } = path.parse(projectPath);
	const [script] = [".yaml", ".yml"]
		.map((ext) => path.join(dir, name + ext))
		.filter((file) => fs.existsSync(file));
	return script ?? null;
}

/** Asks for the file. Null when that was called off. */
export async function chooseScriptFile(
	sender: Electron.WebContents,
	projectPath: string,
	title: string,
): Promise<string | null> {
	const folder = lastFolder ?? app.getPath("documents");
	const options: SaveDialogOptions = {
		title,
		// macOS doesn't show the title.
		message: title,
		defaultPath: scriptOfLook(projectPath) ?? path.join(folder, scriptNameFor(projectPath)),
		filters: [{ name: "YAML", extensions: ["yaml", "yml"] }],
		properties: ["createDirectory", "showOverwriteConfirmation"],
	};
	const window = BrowserWindow.fromWebContents(sender);
	const { canceled, filePath } = window
		? await dialog.showSaveDialog(window, options)
		: await dialog.showSaveDialog(options);
	if (canceled || !filePath) return null;
	lastFolder = path.dirname(filePath);
	if (/\.ya?ml$/i.test(filePath)) return filePath;
	const file = `${filePath}.yaml`;
	// Nobody was asked whether this one may be replaced.
	if (fs.existsSync(file))
		throw new Error(`${path.basename(file)} is there already. Choose it to replace it.`);
	return file;
}
