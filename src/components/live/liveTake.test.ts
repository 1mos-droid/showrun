import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Stands in for the browser's recorder. */
class Recorder extends EventTarget {
	state = "recording";
	pause = () => {
		this.state = "paused";
	};
	resume = () => {
		this.state = "recording";
	};
	stop = () => {
		this.state = "inactive";
		this.dispatchEvent(new Event("stop"));
	};
}

const recorded: { recorder: Recorder; path: string; finish: ReturnType<typeof vi.fn> }[] = [];
let startProblem: string | undefined;
vi.mock("@/hooks/recordingMimeType", () => ({ getRecordingMimeTypes: () => ["video/webm"] }));
vi.mock("@/hooks/screenRecorder", () => ({
	startScreenRecorder: async () => {
		if (startProblem) throw new Error(startProblem);
		const path = `/recording-${recorded.length + 1}.webm`;
		const finish = vi.fn(async (_lastsMs: number) => ({ success: true, path }));
		const recorder = new Recorder();
		recorded.push({ recorder, path, finish });
		return {
			recorder,
			writer: { write: vi.fn(), finish, discard: vi.fn(), failureMessage: "" },
			streamId: path,
			portalStart: { startedAt: Promise.resolve(Date.now()) },
		};
	},
}));

const { LiveTakes } = await import("./liveTake");

const area = (x: number) => ({ x, y: 0, width: 0.1, height: 0.1 });
const track = () => ({ getSettings: () => ({ width: 800, height: 600 }) }) as MediaStreamTrack;

describe("the takes of a live session", () => {
	const asked: string[] = [];
	const api = {
		setRecordingState: vi.fn(async (isRecording: boolean) => {
			asked.push(isRecording ? "begins" : "ends");
		}),
		pauseCursorCapture: vi.fn(async () => undefined),
		resumeCursorCapture: vi.fn(async () => undefined),
		openLoadingRecordingEditor: vi.fn(async () => {
			asked.push("loading");
			return { success: true };
		}),
		setCurrentVideoPath: vi.fn(async (path: string, _options: unknown) => {
			asked.push(path);
		}),
		finishRecordingEditor: vi.fn(async (_problem?: string) => undefined),
		switchToEditor: vi.fn(async () => undefined),
	};

	beforeEach(() => {
		vi.useFakeTimers();
		vi.clearAllMocks();
		vi.stubGlobal("window", { electronAPI: api });
		vi.stubGlobal("MediaStream", class {});
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		recorded.length = 0;
		asked.length = 0;
		startProblem = undefined;
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("leaves out what happens on Hold", async () => {
		const takes = new LiveTakes();
		await takes.want(track(), "window");
		vi.advanceTimersByTime(1000);
		takes.hold(true);
		vi.advanceTimersByTime(5000);
		takes.hold(false);
		vi.advanceTimersByTime(500);
		expect(await takes.open(false)).toBe(true);
		expect(recorded[0].finish).toHaveBeenCalledWith(1500);
		expect(api.pauseCursorCapture).toHaveBeenCalledTimes(1);
		expect(api.resumeCursorCapture).toHaveBeenCalledTimes(1);
	});

	it("ends while it is on Hold", async () => {
		const takes = new LiveTakes();
		takes.hold(true);
		await takes.want(track(), "window");
		vi.advanceTimersByTime(700);
		takes.hold(false);
		vi.advanceTimersByTime(300);
		takes.hold(true);
		vi.advanceTimersByTime(9000);
		await takes.open(false);
		expect(recorded[0].finish).toHaveBeenCalledWith(300);
	});

	it("is another one for everything that is shared, and the last one opens", async () => {
		const takes = new LiveTakes();
		const first = track();
		await takes.want(first, "window");
		await takes.want(first, "window");
		await takes.want(track(), "screen");
		await takes.open(true);
		// Finishing a file changes what the editor would load, so its window comes first.
		expect(asked).toEqual([
			"begins",
			"ends",
			"begins",
			"ends",
			"loading",
			"/recording-1.webm",
			"/recording-2.webm",
		]);
		expect(api.setCurrentVideoPath).toHaveBeenLastCalledWith("/recording-2.webm", {
			hideOverlayCursorByDefault: true,
			captureSourceKind: "screen",
			blurredAreas: [],
		});
		expect(api.finishRecordingEditor).toHaveBeenCalledWith(undefined);
	});

	it("tells the editor everything that was blurred at any time", async () => {
		const takes = new LiveTakes();
		takes.blur([area(0.3), area(0.6)]);
		await takes.want(track(), "window");
		takes.blur([area(0.2), area(0.6)]);
		await takes.open(false);
		const { blurredAreas } = api.setCurrentVideoPath.mock.calls[0][1] as {
			blurredAreas: { x: number; width: number }[];
		};
		expect(blurredAreas.map(({ x }) => x)).toEqual([0.2, 0.6]);
		expect(blurredAreas[0].width).toBeCloseTo(0.2);
	});

	it("leaves the editor closed when there is nothing, and knows why", async () => {
		const takes = new LiveTakes();
		startProblem = "The disk is full.";
		await takes.want(track(), "window");
		expect(await takes.open(false)).toBe(false);
		expect(takes.problem).toBe("The disk is full.");
		expect(asked).toEqual([]);
	});

	it("says in the editor that the file couldn't be saved", async () => {
		const takes = new LiveTakes();
		await takes.want(track(), "window");
		recorded[0].finish.mockResolvedValue({ success: false, message: "It is gone." });
		expect(await takes.open(false)).toBe(true);
		expect(api.finishRecordingEditor).toHaveBeenCalledWith("It is gone.");
		expect(api.setCurrentVideoPath).not.toHaveBeenCalled();
	});
});
