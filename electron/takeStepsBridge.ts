import { ipcRenderer } from "electron";
import type { TakeStepsApi, TakeStepsCommand } from "../src/shared/takeSteps";
import { unwrapResult } from "./ipc/plainResult";

const invoke = <T>(command: TakeStepsCommand) =>
	unwrapResult<T>(ipcRenderer.invoke("take-steps", command));

/** The steps of a take for the editor. */
export const takeStepsBridge: TakeStepsApi = {
	load: (videoPath) => invoke({ do: "load", videoPath }),
	read: (videoPath) => invoke({ do: "read", videoPath }),
	still: (videoPath) => invoke({ do: "still", videoPath }),
	change: (videoPath, change) => invoke({ do: "change", videoPath, change }),
	picture: (videoPath, ms, width) => invoke({ do: "picture", videoPath, ms, width }),
	label: (videoPath, ms, at) => invoke({ do: "label", videoPath, ms, at }),
};
