import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { agentStepsPath } from "../../../src/shared/agentSteps";
import type { TakeStepsCommand } from "../../../src/shared/takeSteps";
import { registerTakeStepsHandlers } from "./takeSteps";

const mock = vi.hoisted(() => ({
	handle: vi.fn(),
	trusted: vi.fn(() => true),
	allowed: vi.fn(async () => true),
	picture: vi.fn(async (..._args: unknown[]) => Buffer.from("jpeg")),
}));
vi.mock("electron", () => ({
	app: { getPath: () => "/test", getAppPath: () => "/test" },
	ipcMain: { handle: mock.handle },
}));
vi.mock("../../trustedRenderer", () => ({ isTrustedRenderer: mock.trusted }));
vi.mock("../project/manager", () => ({ isAllowedLocalMediaPath: mock.allowed }));
vi.mock("../ffmpeg/binary", () => ({ getFfmpegBinaryPath: async () => "ffmpeg" }));
vi.mock("../../agent/steps/videoPictures", () => ({ readColorPicture: mock.picture }));

const root = fs.mkdtempSync(path.join(os.tmpdir(), "take-steps-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const videoPath = path.join(root, "take.mp4");
const steps = [
	{ id: "a", action: "click", label: "New project", startMs: 100, endMs: 300, pressMs: 200 },
	{ id: "b", action: "type", text: "Website", startMs: 900, endMs: 1400 },
];
beforeEach(() => {
	vi.clearAllMocks();
	fs.writeFileSync(agentStepsPath(videoPath), JSON.stringify({ version: 2, steps }));
	registerTakeStepsHandlers();
});
const ask = (command: TakeStepsCommand) => mock.handle.mock.calls[0][1]({}, command);
const saved = () => JSON.parse(fs.readFileSync(agentStepsPath(videoPath), "utf8"));

it("gives the editor what is known, and null for any other video", async () => {
	expect(await ask({ do: "load", videoPath })).toEqual({ value: { version: 2, steps } });
	const other = path.join(root, "other.mp4");
	expect(await ask({ do: "load", videoPath: other })).toEqual({ value: null });
});

it("saves what the next take does, and forgets it again", async () => {
	const next = [{ id: "b", action: "type" as const, text: "Garden" }];
	const { value } = await ask({ do: "change", videoPath, change: { next } });
	expect(value).toEqual({ version: 2, steps, next });
	expect(saved()).toEqual(value);
	// Something else changes, and the plan stays.
	const reshot = { notes: [], lengthMs: { before: 1000, after: 900 } };
	await ask({ do: "change", videoPath, change: { reshot } });
	expect(saved()).toEqual({ version: 2, steps, next, reshot });
	await ask({ do: "change", videoPath, change: { next: null } });
	expect(saved()).toEqual({ version: 2, steps, reshot });
});

it("never saves private text or what makes no sense", async () => {
	const next = [
		{ id: "x", action: "type", text: "hunter2", secret: true },
		{ id: "y", action: "explode" },
	] as never;
	await ask({ do: "change", videoPath, change: { next } });
	expect(saved().next).toEqual([{ id: "x", action: "type", secret: true }]);
});

it("shows how the take looked, at a size that makes sense", async () => {
	expect(await ask({ do: "picture", videoPath, ms: 200, width: 240 })).toEqual({
		value: `data:image/jpeg;base64,${Buffer.from("jpeg").toString("base64")}`,
	});
	expect(mock.picture).toHaveBeenLastCalledWith("ffmpeg", videoPath, 200, 240);
	await ask({ do: "picture", videoPath, ms: Number.NaN, width: 1e9 });
	expect(mock.picture).toHaveBeenLastCalledWith("ffmpeg", videoPath, 0, 960);
});

it("only opens recordings of the app, for its own windows", async () => {
	mock.allowed.mockResolvedValueOnce(false);
	expect(await ask({ do: "load", videoPath })).toEqual({
		error: "Showrun can't open this recording.",
	});
	mock.trusted.mockReturnValueOnce(false);
	expect(() => ask({ do: "load", videoPath })).toThrow("Invalid renderer");
});
