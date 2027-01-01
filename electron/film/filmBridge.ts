import { ipcRenderer } from "electron";
import type { FilmApi } from "../../src/shared/film";

/** For the window that draws a film. */
export const filmBridge: FilmApi = {
	plan: () => ipcRenderer.invoke("film-plan"),
	sound: (wav) => ipcRenderer.invoke("film-sound", wav),
	picture: (index, picture) => ipcRenderer.invoke("film-picture", index, picture),
	end: (problem) => ipcRenderer.invoke("film-end", problem),
};
