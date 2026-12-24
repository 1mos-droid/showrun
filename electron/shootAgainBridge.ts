import { ipcRenderer } from "electron";
import type { ShootAgainApi, ShootCommand, ShootStatus } from "../src/shared/shootAgain";
import { unwrapResult } from "./ipc/plainResult";

const invoke = <T>(command: ShootCommand) =>
	unwrapResult<T>(ipcRenderer.invoke("shoot-again", command));

/** "Shoot again" for the editor and for the window with its questions. */
export const shootAgainBridge: ShootAgainApi = {
	describe: () => invoke({ do: "describe" }),
	start: (request) => invoke({ do: "start", request }),
	answer: (id, answer) => invoke({ do: "answer", id, answer }),
	pointer: () => invoke({ do: "pointer" }),
	stop: () => invoke({ do: "stop" }),
	status: () => invoke({ do: "status" }),
	seen: (version) => invoke({ do: "seen", version }),
	onStatus(callback) {
		const listener = (_event: Electron.IpcRendererEvent, status: ShootStatus) =>
			callback(status);
		ipcRenderer.on("shoot-again-status", listener);
		return () => ipcRenderer.removeListener("shoot-again-status", listener);
	},
	saveScript: (title) => invoke({ do: "saveScript", title }),
	setQuestionHeight: (height) => ipcRenderer.send("shoot-again-question-height", height),
};
