import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => "/tmp" }, BrowserWindow: {} }));
vi.mock("../cursor/telemetry", () => ({
	getCursorCaptureElapsedMs: () => 0,
	recordedAreaBounds: () => null,
}));

import { agentSteps, beginAgentSteps, pauseAgentSteps, resumeAgentSteps } from "./agentSteps";

beforeEach(() => vi.useFakeTimers({ now: 100_000 }));
afterEach(() => {
	agentSteps.end();
	vi.useRealTimers();
});

it("leaves the pauses of a portal recording out of the steps' times", () => {
	beginAgentSteps(99_000);
	agentSteps.chapter("Before");
	vi.advanceTimersByTime(2000);
	pauseAgentSteps();
	// Pausing twice is one pause, and an action during it falls where the video stopped.
	vi.advanceTimersByTime(5000);
	pauseAgentSteps();
	agentSteps.chapter("During");
	resumeAgentSteps();
	resumeAgentSteps();
	vi.advanceTimersByTime(1000);
	agentSteps.chapter("After");
	const times = () => agentSteps.current().steps.map(({ startMs }) => startMs);
	expect(times()).toEqual([1000, 3000, 4000]);
	// The next take starts with a clean clock, even when this one ended paused.
	pauseAgentSteps();
	agentSteps.end();
	beginAgentSteps();
	vi.advanceTimersByTime(700);
	agentSteps.chapter("Next");
	expect(times()).toEqual([700]);
});
