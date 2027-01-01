import path from "node:path";
import { IN_PLACE_PROJECT_FILE_EXTENSIONS } from "../../src/shared/projectFiles";
import { readFilmSize } from "../film/filmSize";
import type { FilmSize } from "../film/planFilm";
import { type Output, readOutput } from "../script/outputs";
import { ScriptError } from "../script/scriptValues";

// What someone typed after "showrun" in a terminal.

export type Command = { isVerbose: boolean } & (
	| {
			do: "shoot";
			script: string;
			/** Only plays it, to see whether it still works. */
			isCheck: boolean;
			/** What to make, in place of what the script says. */
			outputs: Output[];
			/** Where that goes, in place of the script's folder. */
			folder?: string;
	  }
	| { do: "render"; project: string; outputs: Output[]; folder?: string }
	/** Makes a launch film, or pictures of its scenes to look at. */
	| { do: "film"; film: string; file: string; size: FilmSize }
	/** Writes the first version of a film from a demo. */
	| { do: "draftFilm"; project: string; film: string }
	| { do: "help" }
	| { do: "version" }
	/** Showrun starts itself with this, on a screen that nobody sees. */
	| { do: "hiddenScreen" }
	/** Measures live mode on this computer. */
	| { do: "liveCheck" }
	/** Showrun doesn't understand it. */
	| { do: "nothing"; why: string }
);

export const HELP = `Showrun makes demos of your app from a script.

  showrun shoot <script.yaml> [files…]   Plays a script, records it, and makes its files
  showrun shoot <script.yaml> --check    Only plays it, to see whether it still works
  showrun render <project.showrun> <files…>   Makes files from a project
  showrun guide <project.showrun> <folder>    Writes a guide with pictures
  showrun film <project.showrun> <film.yaml>  Drafts a launch film of a demo, as text to change
  showrun film <film.yaml> <film.png>    Shows every scene of a film in one picture
  showrun film <film.yaml> <film.mp4>    Makes the film
  showrun <project.showrun>              Opens a project to change it

Files
  demo.mp4          A video
  demo.gif          A GIF
  chapters/*.gif    One GIF for every chapter
  guide/            A written guide

Options
  --size <size>     Videos: 720p, 1080p, 1440p, 4k or source. GIFs: small, medium, large or original
  --fps <number>    Videos: 24, 30 or 60. GIFs: 15, 20, 25 or 30
  --title <text>    The title of a guide
  --out <folder>    Puts the files there
  --verbose         Shows everything that Showrun logs

A script moves your mouse and types, so leave both alone while it plays. Shoot
only scripts that you trust. Text that nobody should read stays out of it:
"type private: password" types what the variable SHOWRUN_TEXT_PASSWORD holds.
`;

/** Not for people, so the help leaves it out. */
export const HIDDEN_SCREEN = "hidden-screen";
const LIVE_CHECK = "live-check";
const COMMANDS = ["shoot", "render", "guide", "film", "help", "version"];
const OPTIONS = ["--size", "--fps", "--title", "--out"];

const HOW_TO_FILM =
	"Which film, and which file? For example: showrun film demo.showrun film.yaml, and then showrun film film.yaml film.mp4";

const isProject = (file: string) =>
	IN_PLACE_PROJECT_FILE_EXTENSIONS.includes(path.extname(file).slice(1));
const isFilm = (file: string) => /\.ya?ml$/i.test(file);

/** Null when the files don't fit together. */
function readFilm(
	files: readonly string[],
	look: Record<string, string>,
	folder: string | undefined,
	isVerbose: boolean,
): Command | null {
	const [from, to, ...others] = files;
	if (!from || !to || others.length) return null;
	const target = folder ? path.join(folder, to) : to;
	if (isProject(from) && isFilm(to)) {
		const [option] = Object.keys(look);
		if (option) throw new ScriptError(`--${option} fits a video, not the text of a film.`);
		return { do: "draftFilm", project: from, film: target, isVerbose };
	}
	if (!isFilm(from) || !/\.(mp4|png)$/i.test(to)) return null;
	const isPicture = /\.png$/i.test(to);
	const [option] = Object.keys(look).filter(
		(name) => name === "title" || (isPicture && name === "fps"),
	);
	if (option) throw new ScriptError(`--${option} fits none of the files.`);
	return { do: "film", film: from, file: target, size: readFilmSize(look), isVerbose };
}

/** The project that the arguments ask to open. */
export function readProjectFile(args: readonly string[]): string | null {
	const file = args.find((arg) => !arg.startsWith("-"));
	const kind = path.extname(file ?? "").slice(1);
	return file && IN_PLACE_PROJECT_FILE_EXTENSIONS.includes(kind) ? file : null;
}

/**
 * The command in the arguments of the program, or null when it was only
 * opened. Chromium's own switches can come before it.
 */
export function readCommandLine(args: readonly string[]): Command | null {
	const start = args.findIndex((arg) => !arg.startsWith("-"));
	const before = start < 0 ? args : args.slice(0, start);
	if (before.includes("--help")) return { do: "help", isVerbose: false };
	if (before.includes("--version")) return { do: "version", isVerbose: false };
	const [name] = start < 0 ? [] : args.slice(start);
	if (name === HIDDEN_SCREEN) return { do: "hiddenScreen", isVerbose: true };
	if (name === LIVE_CHECK) return { do: "liveCheck", isVerbose: args.includes("--verbose") };
	if (!name || !COMMANDS.includes(name)) return null;

	const words: string[] = [];
	const options: Record<string, string> = {};
	let [isCheck, isVerbose] = [false, false];
	const nothing = (why: string): Command => ({ do: "nothing", why, isVerbose });
	const rest = args.slice(start + 1);
	for (let index = 0; index < rest.length; index++) {
		const arg = rest[index];
		const [option, value] = arg.split(/=(.*)/s);
		if (!arg.startsWith("-")) words.push(arg);
		else if (arg === "--help" || arg === "-h") return { do: "help", isVerbose };
		else if (arg === "--check") isCheck = true;
		else if (arg === "--verbose") isVerbose = true;
		else if (OPTIONS.includes(option)) {
			const text = value ?? rest[++index];
			if (!text) return nothing(`${option} needs a value.`);
			options[option.slice(2)] = text;
		} else return nothing(`Showrun doesn't know the option ${option}.`);
	}

	const { out: folder, ...look } = options;
	const [file, ...files] = words;
	/** An option can fit some of the files only, but not none. */
	const outputs = () => {
		const fitting = new Set<string>();
		const list = files.map((output) => {
			const kind = readOutput({ file: output }).kind;
			const fits = Object.entries(look).filter(([option]) =>
				kind === "guide" ? option === "title" : option !== "title",
			);
			for (const [option] of fits) fitting.add(option);
			return readOutput({ file: output, ...Object.fromEntries(fits) });
		});
		const useless = Object.keys(look).find((option) => !fitting.has(option));
		if (useless) throw new ScriptError(`--${useless} fits none of the files.`);
		return list;
	};
	const place = folder ? { folder } : {};
	if (isCheck && (name !== "shoot" || files.length || folder))
		return nothing("--check only plays a script. It makes no files.");
	try {
		switch (name) {
			case "shoot":
				if (!file) return nothing("Which script? For example: showrun shoot demo.yaml");
				return { do: name, script: file, isCheck, outputs: outputs(), ...place, isVerbose };
			case "render":
				if (!files.length)
					return nothing(
						"Which project, and which files? For example: showrun render demo.showrun demo.mp4",
					);
				return { do: name, project: file, outputs: outputs(), ...place, isVerbose };
			case "guide": {
				if (files.length !== 1)
					return nothing(
						"Which project, and which folder? For example: showrun guide demo.showrun guide",
					);
				files[0] = `${files[0].replace(/[\\/]+$/, "")}/`;
				return { do: "render", project: file, outputs: outputs(), ...place, isVerbose };
			}
			case "film":
				return readFilm(words, look, folder, isVerbose) ?? nothing(HOW_TO_FILM);
			case "version":
				return { do: name, isVerbose };
			default:
				return { do: "help", isVerbose };
		}
	} catch (error) {
		if (error instanceof ScriptError) return nothing(error.message);
		throw error;
	}
}
