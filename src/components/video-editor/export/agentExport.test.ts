import { describe, expect, it, vi } from "vitest";
import { type AgentExportCommand, createAgentExports } from "../hooks/agentExport";
import type { Chapter } from "../steps/chapters";

const mp4 = {
	kind: "export",
	format: "mp4",
	outputPath: "/tmp/demo.mp4",
	revision: crypto.randomUUID(),
	resolution: "4k",
	quality: "quality",
	fps: 60,
} as const;

function setup() {
	const jobs = createAgentExports();
	const session: Parameters<typeof jobs>[1]["session"] = {
		isExporting: false,
		hasPendingExportSave: false,
		exportProgress: null,
		exportError: null,
		exportRunIdRef: { current: 0 },
		cancelledExportRunIdRef: { current: null },
	};
	let resolve!: (path?: string) => void;
	const run = vi.fn(() => {
		session.exportRunIdRef.current++;
		return new Promise<string | undefined>((done) => {
			resolve = done;
		});
	});
	const cancel = vi.fn();
	const runAudio = vi.fn(run.getMockImplementation()!);
	const makeGuide = vi.fn(run.getMockImplementation()!);
	const take = { hasSteps: true, chapters: [] as Chapter[] };
	const request = (command: AgentExportCommand) =>
		jobs(command, {
			session,
			run,
			runAudio,
			makeGuide,
			cancel,
			canvas: { width: 1080, height: 1920 },
			...take,
		});
	return {
		request,
		session,
		take,
		run,
		runAudio,
		makeGuide,
		cancel,
		finish: async (path?: string) => resolve(path),
	};
}

describe("editor export jobs", () => {
	it("runs an audio-only job without starting the video renderer", async () => {
		const { request, run, runAudio, finish } = setup();
		const start = {
			kind: "export",
			revision: mp4.revision,
			format: "m4a",
			outputPath: "/tmp/demo.m4a",
			trackIndex: 0,
		} as const;
		const jobId = request(start).jobId!;
		expect(runAudio).toHaveBeenCalledWith(start);
		expect(run).not.toHaveBeenCalled();
		await finish(start.outputPath);
		expect(request({ kind: "status", jobId })).toMatchObject({
			state: "completed",
			path: start.outputPath,
		});
	});
	it("reserves a single render before React updates, and keeps the saved result", async () => {
		const { request, session, run, finish, cancel } = setup();
		const jobId = request(mp4).jobId!;
		expect(run).toHaveBeenCalledWith(
			{ format: "mp4", quality: "high", encodingMode: "quality", mp4FrameRate: 60 },
			{ agentOutputPath: mp4.outputPath },
		);
		expect(request(mp4).error).toBeTruthy();
		session.isExporting = true;
		session.exportProgress = {
			currentFrame: 3,
			totalFrames: 10,
			percentage: 30,
			estimatedTimeRemaining: 5,
		};
		expect(request({ kind: "status", jobId })).toMatchObject({
			state: "running",
			percentage: 30,
			currentFrame: 3,
			estimatedSeconds: 5,
		});
		await finish(mp4.outputPath);
		expect(request({ kind: "cancel", jobId })).toMatchObject({
			state: "completed",
			percentage: 100,
			path: mp4.outputPath,
		});
		expect(cancel).not.toHaveBeenCalled();
	});
	it("does not cancel replacement manual exports or reveal their progress", () => {
		const { request, session, cancel } = setup();
		const jobId = request(mp4).jobId!;
		session.isExporting = true;
		session.exportRunIdRef.current++;
		expect(request({ kind: "cancel", jobId })).toMatchObject({ state: "cancelled" });
		expect(request({ kind: "status", jobId })).not.toHaveProperty("percentage");
		expect(cancel).not.toHaveBeenCalled();
	});
	it("rejects unknown jobs and permits cancellation only while rendering", () => {
		const { request, session, cancel } = setup();
		const jobId = request(mp4).jobId!;
		session.isExporting = true;
		session.exportProgress = {
			phase: "saving",
			currentFrame: 10,
			totalFrames: 10,
			percentage: 95,
			estimatedTimeRemaining: Infinity,
		};
		expect(request({ kind: "cancel", jobId }).error).toBeTruthy();
		session.exportProgress = null;
		expect(request({ kind: "cancel", jobId: crypto.randomUUID() }).error).toBeTruthy();
		expect(cancel).not.toHaveBeenCalled();
		expect(request({ kind: "cancel", jobId }).state).toBe("cancelled");
		expect(request({ kind: "cancel", jobId }).state).toBe("cancelled");
		expect(cancel).toHaveBeenCalledOnce();
	});
	it("uses portrait canvas proportions for GIF and only accepts the requested path", async () => {
		const { request, run, finish } = setup();
		const jobId = request({
			kind: "export",
			revision: mp4.revision,
			format: "gif",
			outputPath: "/tmp/demo.gif",
			fps: 15,
			loop: false,
			optimize: true,
			size: "medium",
		}).jobId!;
		expect(run).toHaveBeenCalledWith(
			{
				format: "gif",
				gifConfig: {
					width: 406,
					height: 720,
					frameRate: 15,
					loop: false,
					optimizeSize: true,
					sizePreset: "medium",
				},
			},
			{ agentOutputPath: "/tmp/demo.gif" },
		);
		await finish("/tmp/different.gif");
		expect(request({ kind: "status", jobId })).toMatchObject({
			state: "failed",
			path: undefined,
		});
	});
	it("writes a guide into a folder and says why it couldn't", async () => {
		const { request, session, take, makeGuide, finish } = setup();
		const guide = {
			kind: "export",
			format: "guide",
			revision: mp4.revision,
			outputPath: "/tmp/Showrun-1",
		} as const;
		take.hasSteps = false;
		expect(request(guide).error).toContain("no steps");
		take.hasSteps = true;
		const first = request({ ...guide, title: "First steps" }).jobId!;
		expect(makeGuide).toHaveBeenCalledExactlyOnceWith("/tmp/Showrun-1", "First steps");
		await finish("/tmp/Showrun-1/guide.html");
		await vi.waitFor(() =>
			expect(request({ kind: "status", jobId: first })).toMatchObject({
				state: "completed",
				path: "/tmp/Showrun-1",
				isFolder: true,
			}),
		);

		const second = request(guide).jobId!;
		await finish();
		session.exportError = "The disk is full.";
		await vi.waitFor(() =>
			expect(request({ kind: "status", jobId: second })).toMatchObject({
				state: "failed",
				message: "The disk is full.",
			}),
		);
		// Another export's trouble isn't this one's.
		session.exportRunIdRef.current++;
		expect(request({ kind: "status", jobId: second })).toMatchObject({
			message: "Export failed. Check the editor for details.",
		});
	});
	it("makes one GIF for every chapter", () => {
		const { request, take, run } = setup();
		const gifs = {
			kind: "export",
			format: "gif",
			perChapter: true,
			revision: mp4.revision,
			outputPath: "/tmp/Showrun-2",
			fps: 15,
			loop: true,
			optimize: false,
			size: "medium",
		} as const;
		expect(request(gifs).error).toContain("no chapters");
		expect(run).not.toHaveBeenCalled();
		take.chapters = [{ id: "a", title: "Make a project", startMs: 0, endMs: 4000 }];
		request(gifs);
		expect(run).toHaveBeenCalledWith(expect.objectContaining({ format: "gif" }), {
			parts: {
				folder: "/tmp/Showrun-2",
				files: [{ startMs: 0, endMs: 4000, fileName: "1 Make a project.gif" }],
			},
		});
	});
});
