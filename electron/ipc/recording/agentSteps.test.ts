import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentStepsPath } from "../../../src/shared/agentSteps";

const screens = vi.hoisted(() => ({
	list: [
		{ id: 1, label: "Built-in", bounds: { x: 0, y: 0, width: 1000, height: 800 } },
		{ id: 2, label: "Dell", bounds: { x: 1000, y: 0, width: 2000, height: 1000 } },
	],
}));
vi.mock("electron", () => ({
	app: { getPath: () => "/tmp", getAppPath: () => "/tmp" },
	BrowserWindow: {},
}));
vi.mock("../utils", async (original) => ({
	...(await original<typeof import("../utils")>()),
	getScreen: () => ({ getAllDisplays: () => screens.list }),
}));

import { setPortalShare, setSelectedSource } from "../state";
import {
	agentSteps,
	beginAgentSteps,
	pauseAgentSteps,
	resumeAgentSteps,
	saveAgentSteps,
} from "./agentSteps";

afterEach(() => {
	agentSteps.end();
	setSelectedSource(null);
	vi.useRealTimers();
});

it("leaves the pauses of a portal recording out of the steps' times", () => {
	vi.useFakeTimers({ now: 100_000 });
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

describe("what was recorded", () => {
	const recorded = () => {
		beginAgentSteps();
		agentSteps.end();
		return agentSteps.current().target;
	};

	it("is the window, screen or area that was picked", () => {
		setSelectedSource({
			id: "window:42:0",
			name: "Mail — Inbox",
			windowTitle: "Inbox",
			appName: "Mail",
		});
		// The window's bounds are not known here, so it has no size.
		expect(recorded()).toEqual({ kind: "window", title: "Inbox", app: "Mail" });
		setSelectedSource({ id: "screen:1:0", name: "Screen 2", display_id: "2" });
		expect(recorded()).toEqual({
			kind: "screen",
			name: "Dell",
			size: { width: 2000, height: 1000 },
		});
	});

	it("is what Hyprland's picker shared, also when that is known later", () => {
		setSelectedSource({ id: "screen:linux-portal", name: "Screen" });
		beginAgentSteps();
		setPortalShare({ kind: "region", monitor: "DP-1", x: 10, y: 20, width: 300, height: 200 });
		agentSteps.end();
		expect(agentSteps.current().target).toEqual({
			kind: "screen",
			name: "DP-1",
			area: { x: 10, y: 20, width: 300, height: 200 },
		});
	});

	it("is what the agent asked for where the system doesn't tell", () => {
		agentSteps.setTarget({ kind: "window", title: "Notes" });
		expect(recorded()).toEqual({ kind: "window", title: "Notes" });
		expect(recorded()).toBeUndefined();
	});
});

describe("a take recorded by hand", () => {
	let dir: string;
	beforeEach(async () => {
		dir = await fs.mkdtemp(path.join(os.tmpdir(), "take-"));
	});
	afterEach(() => fs.rm(dir, { recursive: true, force: true }));

	const saved = async (samples: unknown[]) => {
		const video = path.join(dir, "recording.webm");
		await fs.writeFile(`${video}.cursor.json`, JSON.stringify({ version: 1, samples }));
		setSelectedSource({ id: "screen:0:0", name: "Screen 1", display_id: "1" });
		beginAgentSteps();
		await saveAgentSteps(video, { nativeStop: true });
		return fs.readFile(agentStepsPath(video), "utf8").then(JSON.parse, () => null);
	};

	it("gets its steps from the clicks", async () => {
		expect(
			await saved([
				{ timeMs: 900, cx: 0.25, cy: 0.5, interactionType: "click", mouseButton: 1 },
				{ timeMs: 980, cx: 0.25, cy: 0.5, interactionType: "mouseup", mouseButton: 1 },
			]),
		).toMatchObject({
			version: 2,
			target: { kind: "screen", name: "Built-in", size: { width: 1000, height: 800 } },
			steps: [{ action: "click", endMs: 980, at: { cx: 0.25, cy: 0.5 } }],
		});
	});

	it("gets no file when nothing was clicked", async () => {
		expect(await saved([{ timeMs: 0, cx: 0.5, cy: 0.5 }])).toBeNull();
	});
});
