import { ipcRenderer } from "electron";
import type { ShootAgainApi, ShootCommand, ShootStatus } from "../src/shared/shootAgain";

const invoke = async (command: ShootCommand) => {
	const { error, value } = await ipcRenderer.invoke("shoot-again", command);
	// Electron puts its own words around errors that are thrown in a handler.
	if (error !== undefined) throw new Error(error);
	return value;
};

/** "Shoot again" for the editor and for the window with its questions. */
export const shootAgainBridge: ShootAgainApi = {
	describe: () => invoke({ do: "describe" }),
	start: (request) => invoke({ do: "start", request }),
	answer: (id, answer) => invoke({ do: "answer", id, answer }),
	stop: () => invoke({ do: "stop" }),
	status: () => invoke({ do: "status" }),
	seen: (version) => invoke({ do: "seen", version }),
	onStatus(callback) {
		const listener = (_event: Electron.IpcRendererEvent, status: ShootStatus) =>
			callback(status);
		ipcRenderer.on("shoot-again-status", listener);
		return () => ipcRenderer.removeListener("shoot-again-status", listener);
	},
	setQuestionHeight: (height) => ipcRenderer.send("shoot-again-question-height", height),
};
