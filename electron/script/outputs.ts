import path from "node:path";
import { ScriptError } from "./scriptValues";

// What a script or a command makes from a video: which file, and how large.

const VIDEO_SIZES = ["720p", "1080p", "1440p", "4k", "source"] as const;
const VIDEO_FPS = [24, 30, 60] as const;
const GIF_SIZES = ["small", "medium", "large", "original"] as const;
const GIF_FPS = [15, 20, 25, 30] as const;

type VideoSize = (typeof VIDEO_SIZES)[number];
type VideoFps = (typeof VIDEO_FPS)[number];
type GifLook = {
	size: (typeof GIF_SIZES)[number];
	fps: (typeof GIF_FPS)[number];
	loop: boolean;
};

export type Output = { file: string } & (
	| { kind: "video"; size: VideoSize; fps: VideoFps }
	| ({ kind: "gif" } & GifLook)
	/** One GIF for every chapter. The file is their folder. */
	| ({ kind: "chapters" } & GifLook)
	/** A page, the same as Markdown, and pictures. The file is their folder. */
	| { kind: "guide"; title?: string }
);

/** How it was written down: only a file name, or with more about it. */
export type OutputWords = { file: string; [option: string]: string | undefined };

const OPTIONS: Record<Output["kind"], readonly string[]> = {
	video: ["size", "fps"],
	gif: ["size", "fps", "loop"],
	chapters: ["size", "fps", "loop"],
	guide: ["title"],
};

function kindOf(file: string): Output["kind"] | null {
	if (/[\\/]$/.test(file)) return "guide";
	if (/(^|[\\/])\*\.gif$/.test(file)) return "chapters";
	if (/\.mp4$/.test(file)) return "video";
	return /\.gif$/.test(file) ? "gif" : null;
}

function choose<T extends string | number>(
	what: string,
	value: string | undefined,
	choices: readonly T[],
	usual: T,
): T {
	if (value === undefined) return usual;
	const found = choices.find((choice) => String(choice) === value.toLowerCase());
	if (found === undefined)
		throw new ScriptError(`"${value}" isn't a ${what}. Choose ${choices.join(", ")}.`);
	return found;
}

/** Reads what to make, and says what is wrong with it. */
export function readOutput({ file, ...options }: OutputWords): Output {
	const kind = kindOf(file);
	if (!kind)
		throw new ScriptError(
			`Showrun can't make "${file}". It makes videos (demo.mp4), GIFs (demo.gif), one GIF for every chapter (chapters/*.gif) and written guides (guide/).`,
		);
	for (const [name, value] of Object.entries(options))
		if (value !== undefined && !OPTIONS[kind].includes(name))
			throw new ScriptError(
				`"${name}" doesn't fit "${file}". It can have ${OPTIONS[kind].join(", ")}.`,
			);
	const { size, fps, loop, title } = options;
	const gifLook = (): GifLook => ({
		size: choose("GIF size", size, GIF_SIZES, "medium"),
		fps: choose("frame rate for GIFs", fps, GIF_FPS, 15),
		loop:
			choose("yes or no", loop, ["yes", "no", "true", "false"], "yes").match(/yes|true/) !==
			null,
	});
	switch (kind) {
		case "video":
			return {
				kind,
				file,
				size: choose("video size", size, VIDEO_SIZES, "1080p"),
				fps: choose("frame rate for videos", fps, VIDEO_FPS, 30),
			};
		case "guide":
			return { kind, file: file.replace(/[\\/]+$/, ""), ...(title ? { title } : {}) };
		case "chapters":
			return { kind, file: path.dirname(file), ...gifLook() };
		case "gif":
			return { kind, file, ...gifLook() };
	}
}

/**
 * Checks that a script only writes next to itself. It may come from someone
 * else, and must not replace anything elsewhere.
 */
export function staysInside(file: string) {
	const isInside =
		!/[\\:]/.test(file) &&
		!path.posix.isAbsolute(file) &&
		!path.posix.normalize(file).startsWith("..") &&
		!file.startsWith("~");
	if (!isInside)
		throw new ScriptError(
			`"${file}" is outside the script's folder. A script can only use files next to it, with / between folders.`,
		);
}
