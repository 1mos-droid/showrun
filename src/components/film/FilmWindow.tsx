import { useEffect } from "react";
import { createFilmDrawer } from "@/lib/film/drawFilm";
import { playScore, writeWav } from "@/lib/film/score";

/** The window that draws a film for the main process. Nobody sees it. */
async function drawFilm() {
	const { film } = window.electronAPI;
	const { plan, frames, score } = await film.plan();
	if (score) await film.sound(writeWav(playScore(score)));
	const drawer = await createFilmDrawer(plan, async (path) => {
		const found = await window.electronAPI.getLocalMediaUrl(path);
		if (!found.success) throw new Error("A recording of this film can't be read.");
		return found.url;
	});
	try {
		const picture = new Uint8Array(plan.width * plan.height * 4);
		for (const [index, frame] of frames.entries()) {
			await drawer.draw(frame, picture);
			await film.picture(index, picture);
		}
	} finally {
		await drawer.close();
	}
}

let isDrawing = false;

export function FilmWindow() {
	useEffect(() => {
		// React mounts twice while developing.
		if (isDrawing) return;
		isDrawing = true;
		const { film } = window.electronAPI;
		drawFilm().then(
			() => film.end(),
			(error) => film.end(error instanceof Error ? error.message : String(error)),
		);
	}, []);
	return null;
}
