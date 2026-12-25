import { ipcRenderer } from "electron";
import type { LiveApi, LiveCommand, LivePoint } from "../../src/shared/live";
import { unwrapResult } from "../ipc/plainResult";

const invoke = <T>(command: LiveCommand) => unwrapResult<T>(ipcRenderer.invoke("live", command));

/** Live mode, for the Live window and the recording bar. */
export const liveBridge: LiveApi = {
	setup: () => invoke({ do: "setup" }),
	followPointer: (share) => invoke({ do: "followPointer", share }),
	onPoints(callback) {
		const listener = (_event: Electron.IpcRendererEvent, points: LivePoint[]) =>
			callback(points);
		ipcRenderer.on("live-points", listener);
		return () => ipcRenderer.removeListener("live-points", listener);
	},
};
