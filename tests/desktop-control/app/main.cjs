// Taskbook: a small app to drive. It writes down every event it receives, with
// screen positions, so a test can compare what was asked for with what arrived.
//
// TASKBOOK holds its settings as JSON: log (a file), theme, addLabel, addPlace,
// slowMs, position and size. The later settings stand for a new version of the
// app: the button moved, was renamed, and takes longer to answer.
const { app, BrowserWindow, ipcMain } = require("electron");
const { appendFileSync } = require("node:fs");
const path = require("node:path");

const settings = JSON.parse(process.env.TASKBOOK || "{}");
const [width, height] = settings.size ?? [960, 640];

app.setName("Taskbook");
if (settings.userData) app.setPath("userData", settings.userData);
app.on("window-all-closed", () => app.quit());

const log = (entry) => {
	if (settings.log)
		appendFileSync(settings.log, `${JSON.stringify({ t: Date.now(), ...entry })}\n`);
};

app.whenReady().then(async () => {
	const window = new BrowserWindow({
		title: "Taskbook",
		width,
		height,
		...(settings.position ? { x: settings.position[0], y: settings.position[1] } : {}),
		show: false,
		autoHideMenuBar: true,
		backgroundColor: settings.theme === "dark" ? "#16181d" : "#ffffff",
		// This page is ours and loads nothing else.
		webPreferences: { nodeIntegration: true, contextIsolation: false, spellcheck: false },
	});
	ipcMain.on("content-bounds", (event) => {
		event.returnValue = window.getContentBounds();
	});
	ipcMain.on("log", (_event, entry) => log(entry));
	for (const name of ["focus", "blur", "move", "resize"])
		window.on(name, () => {
			log({ type: `window-${name}` });
			window.webContents.send("layout");
		});
	window.webContents.on("render-process-gone", (_event, details) =>
		log({ type: "crashed", reason: details.reason }),
	);
	await window.loadFile(path.join(__dirname, "index.html"), {
		query: { settings: JSON.stringify(settings) },
	});
	window.show();
	window.focus();
	setTimeout(() => {
		window.webContents.send("layout");
		log({ type: "ready", pid: process.pid });
	}, 500);
});
