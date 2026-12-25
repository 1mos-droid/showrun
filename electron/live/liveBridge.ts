import { ipcRenderer } from "electron";
import type { LiveApi, LiveOrder, LivePoint, LiveReport, LiveStatus } from "../../src/shared/live";
import { unwrapResult } from "../ipc/plainResult";

const order = (command: LiveOrder) =>
	unwrapResult<LiveStatus>(ipcRenderer.invoke("live-order", command));
const report = <T>(command: LiveReport) =>
	unwrapResult<T>(ipcRenderer.invoke("live-report", command));

function on<T>(channel: string, callback: (value: T) => void) {
	const listener = (_event: Electron.IpcRendererEvent, value: T) => callback(value);
	ipcRenderer.on(channel, listener);
	return () => ipcRenderer.removeListener(channel, listener);
}

/** Live mode, for the Live window, the recording bar and Home. */
export const liveBridge: LiveApi = {
	order,
	onStatus: (callback) => on<LiveStatus>("live-status", callback),
	setup: () => report({ do: "setup" }),
	followPointer: (share) => report({ do: "followPointer", share }),
	onPoints: (callback) => on<LivePoint[]>("live-points", callback),
	report,
	showPicture: (picture) => ipcRenderer.send("live-picture", picture),
};
