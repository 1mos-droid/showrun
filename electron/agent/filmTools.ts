import { existsSync } from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

// Launch films for agents: one tool to draft a film's text, one to look at its
// scenes, and two to make it and wait for it. The text is a file, so agents
// change it the way they change any other.

export type FilmJob = {
	file: string;
	state: "making" | "done" | "failed" | "stopped";
	/** From 0 to 1. */
	progress: number;
	message?: string;
	notes: string[];
};

export type FilmService = {
	/** The project in the editor. */
	openProject(): Promise<string | null>;
	draft(project: string, film: string): Promise<void>;
	/** A PNG with every scene. */
	pictures(film: string): Promise<{ image: Buffer; notes: string[] }>;
	make(film: string, target: string, look: { size?: string; fps?: string }): Promise<void>;
	status(): FilmJob | null;
	/** Waits until the film is done, at most this long. */
	settled(ms: number): Promise<FilmJob | null>;
	stop(): void;
};

/** How long a call waits before it says how far the film is. */
const WAIT_MS = 45_000;

const HOW_TO_WRITE = `A film is a YAML file with "demo: demo.showrun" and a list of "scenes:". The scenes:
- say: large words alone. *Asterisks* give words the accent colour.
- show: a step's label, a chapter, 12.5s, start or end. The camera glides over the app from close by, then shows all of it. With text.
- click: the label of a step. That button rises out of the app and is pressed on the beat. With text.
- point at: the label of something that the pointer only went to, like a price or a message. The card it is on rises. With text.
- type: what a step typed. With text.
- end: the name. With line, link and icon.
When a label comes more than once: "near: Ama Darko" is the one beside that text, and raises the card with both; "number: 2" is the second.
Any scene can have tone (dark, light, accent) and beats (4 is about 2 seconds), and "in: other.showrun" for another demo. At the top: music (on, calm, none or a file; calm is a piano for films about people and care), tempo and colors (accent, dark, light).
What makes a good one: 15 to 40 seconds, the claim in the first 3, one promise, two to four words in most scenes, no sentence that a friend wouldn't say, and only claims the user confirmed.`;

function describe(job: FilmJob | null): string {
	if (!job) return "No film is being made.";
	const notes = job.notes.map((note) => `\n- ${note}`).join("");
	switch (job.state) {
		case "making":
			return `Making ${job.file}, ${Math.round(job.progress * 100)}%. Call film_status to wait for it.`;
		case "done":
			return `Made ${job.file}.${notes}`;
		case "stopped":
			return "Stopped. No file was made.";
		case "failed":
			return `It didn't work: ${job.message ?? "unknown reason"}`;
	}
}

const text = (value: string) => ({ type: "text" as const, text: value });
type Content = ReturnType<typeof text> | { type: "image"; data: string; mimeType: string };

async function reply(work: () => Promise<string | Content[]>) {
	try {
		const answer = await work();
		return { content: typeof answer === "string" ? [text(answer)] : answer };
	} catch (error) {
		const problem = error instanceof Error ? error.message : String(error);
		return { isError: true, content: [text(problem)] };
	}
}

function absolute(file: string, endings: RegExp, example: string) {
	if (!path.isAbsolute(file)) throw new Error(`Give the whole path, like ${example}.`);
	if (!endings.test(file)) throw new Error(`${path.basename(file)} should end like ${example}.`);
	return file;
}
const filmAt = (file: string) => absolute(file, /\.ya?ml$/i, "/home/me/app/film.yaml");

export function registerFilmTools(server: McpServer, service: FilmService, waitMs = WAIT_MS) {
	const film = z.string().describe("Absolute path of the film's text, ending with .yaml");

	server.registerTool(
		"draft_film",
		{
			description: `Start a launch film from a demo: writes a text with its scenes, taken from the demo's steps and notes, for you to change. A film isn't a demo with cards around it. It has large words, close looks at single buttons and music on the beat. ${HOW_TO_WRITE} Then look at it with film_pictures.`,
			inputSchema: {
				film: film.describe(
					"Absolute path of the new text, ending with .yaml, in the folder of the demo or one above it",
				),
				project: z
					.string()
					.optional()
					.describe("Path of a .showrun project; defaults to the one open in the editor"),
			},
		},
		({ film: file, project }) =>
			reply(async () => {
				const from = project ?? (await service.openProject());
				if (!from) throw new Error("No project is open. Pass the path of one as project.");
				await service.draft(from, filmAt(file));
				return `Wrote ${file}. Change its words with the user, then call film_pictures to look at it.`;
			}),
	);

	server.registerTool(
		"film_pictures",
		{
			description:
				"Look at every scene of a launch film in one picture, in a few seconds, before you make it. Check that the words are short and right, that they don't hide anything, and that the lifted button or panel is whole. Show the user.",
			inputSchema: { film },
		},
		({ film: file }) =>
			reply(async () => {
				const { image, notes } = await service.pictures(filmAt(file));
				return [
					{ type: "image", data: image.toString("base64"), mimeType: "image/png" },
					...(notes.length ? [text(notes.map((note) => `- ${note}`).join("\n"))] : []),
				];
			}),
	);

	server.registerTool(
		"make_film",
		{
			description:
				"Make the MP4 of a launch film, with music and sounds. It works in the background and leaves the mouse alone. Returns when it is done or after 45 seconds; then call film_status.",
			inputSchema: {
				film,
				file: z.string().describe("Absolute path of the video, ending with .mp4"),
				size: z.enum(["720p", "1080p", "1440p", "4k"]).default("1080p"),
				fps: z.enum(["24", "30", "60"]).default("30"),
				overwrite: z
					.boolean()
					.default(false)
					.describe(
						"Replace the video that is there, like an earlier version of this film",
					),
			},
		},
		({ film: from, file, size, fps, overwrite }) =>
			reply(async () => {
				if (!overwrite && existsSync(file))
					throw new Error(`${file} is there already. Pass overwrite to replace it.`);
				await service.make(
					filmAt(from),
					absolute(file, /\.mp4$/i, "/home/me/app/film.mp4"),
					{
						size,
						fps,
					},
				);
				return describe(await service.settled(waitMs));
			}),
	);

	server.registerTool(
		"film_status",
		{
			description:
				"Wait for make_film: up to 45 seconds, or until the film is done. Pass stop to end it.",
			inputSchema: { stop: z.boolean().default(false) },
		},
		({ stop }) =>
			reply(async () => {
				if (stop) service.stop();
				return describe(await service.settled(waitMs));
			}),
	);
}
