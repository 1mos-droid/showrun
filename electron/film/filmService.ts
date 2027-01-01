import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { FilmJob, FilmService } from "../agent/filmTools";
import { readFilmSize } from "./filmSize";
import { loadFilm, saveDraft } from "./loadFilm";
import { makeFilm, pictureFilm } from "./renderFilm";

/** Makes films for agents, one at a time, while the person goes on with their own things. */
export function createFilmService(openProject: FilmService["openProject"]): FilmService {
	let job: FilmJob | null = null;
	let work: Promise<void> = Promise.resolve();
	let controller = new AbortController();
	let isLooking = false;

	/** Only one window draws at a time. */
	function refuseSecond() {
		if (job?.state === "making")
			throw new Error("Showrun is making a film. Call film_status to wait for it.");
		if (isLooking) throw new Error("Showrun is drawing another film. Try again in a moment.");
	}

	return {
		openProject,
		draft: saveDraft,
		async pictures(film) {
			refuseSecond();
			isLooking = true;
			const target = path.join(os.tmpdir(), `showrun-film-${randomUUID()}.png`);
			try {
				const loaded = await loadFilm(film, readFilmSize({ size: "720p" }));
				await pictureFilm(loaded, target);
				return { image: await fs.readFile(target), notes: loaded.notes };
			} finally {
				isLooking = false;
				await fs.rm(target, { force: true });
			}
		},
		async make(film, target, look) {
			refuseSecond();
			const now: FilmJob = { file: target, state: "making", progress: 0, notes: [] };
			job = now;
			controller = new AbortController();
			const { signal } = controller;
			work = (async () => {
				const loaded = await loadFilm(film, readFilmSize(look));
				now.notes = loaded.notes;
				await makeFilm(loaded, target, {
					song: loaded.song,
					onProgress: (share) => {
						now.progress = share;
					},
					signal,
				});
				now.state = "done";
			})().catch((error) => {
				now.state = signal.aborted ? "stopped" : "failed";
				now.message = error instanceof Error ? error.message : String(error);
			});
		},
		status: () => job,
		async settled(ms) {
			await Promise.race([work, sleep(ms, undefined, { ref: false })]);
			return job;
		},
		stop: () => controller.abort(),
	};
}
