import { readOutput } from "../script/outputs";
import type { FilmSize } from "./planFilm";

const HEIGHTS = { "720p": 720, "1080p": 1080, "1440p": 1440, "4k": 2160 } as const;

/** How large a film is, in the words that fit every video of Showrun. */
export function readFilmSize({ size, fps }: { size?: string; fps?: string }): FilmSize {
	const output = readOutput({ file: "film.mp4", size, fps });
	if (output.kind !== "video") throw new Error("A film is a video.");
	// A film has no recording whose size it could take.
	const height = output.size === "source" ? HEIGHTS["1080p"] : HEIGHTS[output.size];
	return { width: (height * 16) / 9, height, fps: output.fps };
}
