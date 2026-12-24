import { ipcRenderer } from "electron";
import type { ExportFolderApi, ExportFolderCommand } from "../src/shared/exportFolder";
import { unwrapResult } from "./ipc/plainResult";

const invoke = <T>(command: ExportFolderCommand) =>
	unwrapResult<T>(ipcRenderer.invoke("export-folder", command));

/** Exports that are several files, for the editor. */
export const exportFolderBridge: ExportFolderApi = {
	choose: (name, title) => invoke({ do: "choose", name, title }),
	saveGuide: (folder, files) => invoke({ do: "saveGuide", folder, files }),
	openGuide: (page) => invoke({ do: "openGuide", page }),
};
