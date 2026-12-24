import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentStepsTarget } from "../../src/shared/agentSteps";
import type { AgentDesktop } from "./electronDesktop";
import { type AgentRecordingControl, createRecordingControl } from "./recordingControl";

const desktop = {
	name: "Windows",
	monitors: async () => [{ name: "Built-in", focused: true }],
	monitor: async (name: string) => {
		if (name !== "Built-in") throw new Error(`No monitor named "${name}"`);
		return { name, id: 7 };
	},
	windows: async () => [{ address: "window:42:0", title: "Notes", appClass: "Notepad" }],
} as unknown as AgentDesktop;

function setup(recorder: Partial<AgentRecordingControl> = {}) {
	let running = false;
	const targets: (AgentStepsTarget | undefined)[] = [];
	const recording = {
		isRecording: () => running,
		selectSource: vi.fn(async () => true),
		requestStart: vi.fn(() => {
			running = true;
			return true;
		}),
		cancelStart: vi.fn(),
		requestStop: vi.fn(() => {
			running = false;
		}),
		steps: { setTarget: (target?: AgentStepsTarget) => targets.push(target) },
		...recorder,
	};
	const control = createRecordingControl({
		desktop,
		recording: recording as unknown as AgentRecordingControl,
		picker: { scriptPath: null, env: {} },
	});
	return { control, recording, targets };
}

afterEach(() => vi.useRealTimers());

describe("recording control", () => {
	it("records a part of a screen, without the person", async () => {
		const { control, recording, targets } = setup();
		const area = { x: 100, y: 50, width: 640, height: 400 };
		await expect(
			control.start({ screen: "Built-in", area }, { withoutPerson: true }),
		).resolves.toBe("Recording a part of screen Built-in");
		expect(recording.selectSource).toHaveBeenCalledWith({ kind: "screen", displayId: 7, area });
		expect(recording.requestStart).toHaveBeenCalledWith({ withoutPerson: true });
		expect(targets).toEqual([{ kind: "screen", name: "Built-in", area }]);
		expect(await control.stop()).toBe(true);
	});

	it("records a window, and forgets it when nothing started", async () => {
		const { control, recording, targets } = setup({ requestStart: () => false });
		await expect(control.start({ window: "WINDOW:42:0" })).rejects.toThrow("is not open");
		expect(recording.selectSource).toHaveBeenCalledWith({
			kind: "window",
			address: "window:42:0",
		});
		expect(targets).toEqual([{ kind: "window", title: "Notes", app: "Notepad" }, undefined]);
		expect(control.isStarting()).toBe(false);
	});

	it("takes the request back when it waited too long, or when told to", async () => {
		vi.useFakeTimers();
		const { control, recording } = setup({ requestStart: () => true });
		const late = expect(control.start({ screen: "Built-in" })).rejects.toThrow("did not start");
		await vi.advanceTimersByTimeAsync(91_000);
		await late;
		expect(recording.cancelStart).toHaveBeenCalledTimes(1);

		const abort = new AbortController();
		const stopped = expect(
			control.start({ screen: "Built-in" }, {}, abort.signal),
		).rejects.toThrow("did not start");
		await vi.advanceTimersByTimeAsync(1_000);
		abort.abort();
		await vi.advanceTimersByTimeAsync(400);
		await stopped;
		expect(recording.cancelStart).toHaveBeenCalledTimes(2);
	});
});
