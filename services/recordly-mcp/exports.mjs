import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { link, mkdtemp, readdir, rm } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";

const run = promisify(execFile);
const jobId = z.string().uuid();
const gifSizes = { "480p": "small", "720p": "medium", "1080p": "large", source: "original" };
/** "10 Share it.gif" comes after "9 Name it.gif". */
const byNumber = new Intl.Collator("en", { numeric: true });

export function registerExports({
	tool,
	send,
	revision,
	ProjectError,
	rememberExport,
	resolveExport,
}) {
	async function query(kind, id) {
		const response = await send({ kind, jobId: id });
		if (response.jobId !== id)
			throw new ProjectError("The editor returned a different export job. Check Showrun.");
		return response;
	}
	async function result(job) {
		if (job.state !== "completed") return job;
		if (!job.path) throw new ProjectError("Completed export did not report an output file.");
		// A guide, or a GIF for every chapter. An exportId stands for a single file.
		if (job.isFolder)
			return { ...job, files: (await readdir(job.path)).sort(byNumber.compare) };
		return { ...job, exportId: await rememberExport(job.path) };
	}
	async function start({ wait, ...options }) {
		let job = await send({ kind: "export", ...options });
		if (!jobId.safeParse(job.jobId).success)
			throw new ProjectError("Editor did not return a job ID. Update Showrun and reconnect.");
		if (!wait) return result(job);
		const deadline = Date.now() + 14 * 60 * 1000;
		while (job.state === "running") {
			if (Date.now() >= deadline)
				return {
					...job,
					message: "Export is still running. Use export_status with this jobId.",
				};
			await delay(750);
			try {
				job = await query("status", job.jobId);
			} catch {
				throw new ProjectError(
					"Lost export status. Check job " + job.jobId + " before retrying.",
				);
			}
		}
		if (job.state !== "completed")
			throw new ProjectError(
				job.message ?? "Export cancelled or interrupted. Check Showrun.",
			);
		return result(job);
	}
	const common = { revision, wait: z.boolean().default(true) };
	tool(
		"export_mp4",
		"Save the current revision locally as MP4. Resolution preserves canvas aspect ratio and sets the long edge to 1280, 1920, 2560 or 3840 pixels. Default 1080p at 30 fps. Use wait=false for long renders and poll export_status. No upload.",
		{
			...common,
			resolution: z
				.enum(["720p", "1080p", "1440p", "2160p", "4k", "source"])
				.default("1080p"),
			fps: z.union([z.literal(24), z.literal(30), z.literal(60)]).default(30),
			quality: z.enum(["fast", "balanced", "quality"]).default("balanced"),
		},
		(args) => start({ ...args, format: "mp4" }),
		false,
	);

	tool(
		"export_gif",
		"Save a silent GIF locally. The size limits canvas height without upscaling. Short clips are recommended. With perChapter=true it makes a folder with one GIF for every chapter that read_steps lists. Use wait=false and export_status for long renders.",
		{
			...common,
			size: z.enum(["480p", "720p", "1080p", "source"]).default("720p"),
			fps: z.union([z.literal(15), z.literal(20), z.literal(25), z.literal(30)]).default(15),
			loop: z.boolean().default(true),
			optimize: z.boolean().default(false),
			perChapter: z.boolean().optional(),
		},
		(args) => start({ ...args, format: "gif", size: gifSizes[args.size] }),
		false,
	);

	tool(
		"export_guide",
		"Write a step-by-step guide from the steps of the open recording into a new local folder: guide.html, the same as guide.md, and a picture for every step in images. It shows only what the edited video shows, and its blurs stay on. Chapters become headings and notes become explanations, so write them with edit_steps first.",
		{
			...common,
			title: z
				.string()
				.trim()
				.min(1)
				.max(120)
				.optional()
				.describe("The guide's heading. Without it, the project's name."),
		},
		(args) => start({ ...args, format: "guide" }),
		false,
	);

	tool(
		"export_status",
		"Get progress for an agent export job. Completed jobs return a local path, with an exportId for inspection when it is one file, or the names of the files when it is a folder.",
		{ jobId },
		async ({ jobId }) => result(await query("status", jobId)),
	);
	tool(
		"cancel_export",
		"Cancel only this running agent job. Finished files are preserved.",
		{ jobId },
		async ({ jobId }) => result(await query("cancel", jobId)),
		false,
	);

	tool(
		"export_audio",
		"Save WAV or M4A directly from a live editor revision. Omit selectors for the full mix. Use trackId (audio[].id) for one imported region or trackIndex for an imported lane. Timing and gain are preserved. Use wait=false for background rendering. Alternatively, give only exportId and format to extract a completed MP4 soundtrack.",
		{
			revision: revision.optional(),
			trackId: z.string().min(1).max(160).optional(),
			trackIndex: z.int().nonnegative().optional(),
			wait: common.wait,
			exportId: z.string().min(1).max(256).optional(),
			format: z.enum(["wav", "m4a"]).default("wav"),
		},
		async ({ exportId, ...options }) => {
			const { revision, trackId, trackIndex, format, wait } = options;
			if (!exportId) {
				if (!revision)
					throw new ProjectError("Provide a live revision or a completed MP4 exportId.");
				if (trackId !== undefined && trackIndex !== undefined)
					throw new ProjectError("Choose either trackId or trackIndex.");
				return start(options);
			}
			if (revision || trackId !== undefined || trackIndex !== undefined || !wait)
				throw new ProjectError("MP4 extraction accepts only exportId and format.");
			const source = await resolveExport(exportId);
			if (!source || extname(source).toLowerCase() !== ".mp4")
				throw new ProjectError("Use a completed MP4 export with an audio track.");
			const parent = dirname(source);
			const temp = await mkdtemp(join(parent, ".recordly-audio-"));
			const rendered = join(temp, "audio." + format);
			const path = join(parent, "Showrun-" + randomUUID() + "." + format);
			try {
				await run(
					process.env.RECORDLY_FFMPEG || "ffmpeg",
					[
						"-nostdin",
						"-v",
						"error",
						"-n",
						"-protocol_whitelist",
						"file",
						"-f",
						"mov",
						"-i",
						source,
						"-map",
						"0:a:0",
						"-vn",
						"-map_metadata",
						"-1",
						"-c:a",
						format === "wav" ? "pcm_s16le" : "aac",
						rendered,
					],
					{ timeout: 300000, windowsHide: true },
				);
				await link(rendered, path);
			} catch {
				throw new ProjectError(
					"Could not extract audio. Check FFmpeg, free space and the MP4 audio track.",
				);
			} finally {
				await rm(temp, { recursive: true, force: true });
			}
			return { path, format, exportId: await rememberExport(path) };
		},
		false,
	);
}
