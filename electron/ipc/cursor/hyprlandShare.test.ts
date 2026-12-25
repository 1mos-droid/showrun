import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	findWindowForFrame,
	isPointInRect,
	normalizePointInRect,
	parseShareClients,
	parseShareMonitors,
	parseShareRecord,
	parseShareSelection,
	parseShareWorkspaces,
	readShareRecord,
	shareRecordPath,
	shareRect,
	trackHyprlandShare,
} from "./hyprlandShare";

const hyprland = vi.hoisted(() => ({ answers: {} as Record<string, string | null> }));
vi.mock("./linuxWaylandPointer", async (original) => ({
	...(await original<typeof import("./linuxWaylandPointer")>()),
	getHyprlandSocketPath: () => "/run/hypr/socket",
	queryHyprland: async (_socket: string, question: string) => hyprland.answers[question] ?? null,
}));

// Two monitors side by side: a 1.5× laptop panel and a 1080p screen.
const monitorsJson = JSON.stringify([
	{
		id: 0,
		name: "eDP-1",
		x: 0,
		y: 0,
		width: 2880,
		height: 1800,
		scale: 1.5,
		transform: 0,
		activeWorkspace: { id: 1, name: "1" },
		specialWorkspace: { id: 0, name: "" },
	},
	{
		id: 1,
		name: "HDMI-A-1",
		x: 1920,
		y: 0,
		width: 1920,
		height: 1080,
		scale: 1,
		transform: 0,
		activeWorkspace: { id: 3, name: "3" },
		specialWorkspace: { id: 0, name: "" },
	},
]);
const monitors = parseShareMonitors(monitorsJson);

const clientsJson = JSON.stringify([
	{
		address: "0x55d1c0e4a2b0",
		at: [1940, 40],
		size: [1200, 800],
		workspace: { id: 3, name: "3" },
		monitor: 1,
		mapped: true,
		hidden: false,
	},
	{
		address: "0x55d1c0e4a300",
		at: [10, 10],
		size: [900, 700],
		workspace: { id: 2, name: "2" },
		monitor: 0,
		mapped: true,
		hidden: false,
	},
	{ address: "bad", at: [0, 0], size: [10, 10] },
]);
const clients = parseShareClients(clientsJson, monitors);

describe("reading what was shared", () => {
	it("understands every kind of picker choice", () => {
		expect(parseShareSelection("screen:HDMI-A-1")).toEqual({
			kind: "screen",
			monitor: "HDMI-A-1",
		});
		expect(parseShareSelection("window:42", "94359372735152")).toEqual({
			kind: "window",
			address: "0x55d1c0e4a2b0",
		});
		expect(parseShareSelection("region:eDP-1@100,50,640,360")).toEqual({
			kind: "region",
			monitor: "eDP-1",
			x: 100,
			y: 50,
			width: 640,
			height: 360,
		});
		expect(parseShareSelection("workspace-id:3")).toEqual({ kind: "workspace", id: 3 });
		expect(parseShareSelection("workspace:dev")).toEqual({ kind: "workspace", name: "dev" });
	});

	it("rejects choices it cannot place", () => {
		// A window handle without its Hyprland address means nothing outside the portal.
		expect(parseShareSelection("window:42", "")).toBeNull();
		expect(parseShareSelection("window:42", "0")).toBeNull();
		expect(parseShareSelection("region:eDP-1@1,2,0,5")).toBeNull();
		expect(parseShareSelection("screen:DP-1\n[SELECTION]/screen:x")).toBeNull();
		expect(parseShareSelection("something-else")).toBeNull();
	});

	it("only trusts a record written for this share", () => {
		const now = 1_766_400_000_000;
		const record = (time: number) => `time=${time}\nselection=screen:eDP-1\naddress=\n`;
		const requestedAt = now - 5000;
		expect(parseShareRecord(record(now / 1000 - 3), requestedAt, now)).toEqual({
			kind: "screen",
			monitor: "eDP-1",
		});
		// Written before this share started: an earlier recording's choice.
		expect(parseShareRecord(record(now / 1000 - 60), requestedAt, now)).toBeNull();
		expect(parseShareRecord("selection=screen:eDP-1\n", requestedAt, now)).toBeNull();
	});
});

describe("reading the picker's record", () => {
	let dir: string | undefined;
	afterEach(() => {
		if (dir) fs.rmSync(dir, { recursive: true, force: true });
		dir = undefined;
	});

	it("reads the newest choice and ignores links", () => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "share-record-"));
		const env = { XDG_RUNTIME_DIR: dir };
		const file = shareRecordPath(env);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const now = Date.now();
		expect(readShareRecord(now - 1000, env, now)).toBeNull();
		fs.writeFileSync(
			file,
			`time=${Math.floor(now / 1000)}\nselection=region:HDMI-A-1@0,0,800,600\naddress=\n`,
		);
		expect(readShareRecord(now - 1000, env, now)).toMatchObject({ kind: "region", width: 800 });
		const elsewhere = path.join(dir, "other");
		fs.renameSync(file, elsewhere);
		fs.symlinkSync(elsewhere, file);
		expect(readShareRecord(now - 1000, env, now)).toBeNull();
	});
});

describe("placing the share on the desktop", () => {
	it("sizes monitors in logical pixels, rotated ones included", () => {
		expect(monitors[0]).toMatchObject({ name: "eDP-1", width: 1920, height: 1200, scale: 1.5 });
		const rotated = parseShareMonitors(
			JSON.stringify([
				{ name: "DP-2", x: 0, y: 0, width: 2560, height: 1440, scale: 2, transform: 1 },
			]),
		);
		expect(rotated[0]).toMatchObject({ width: 720, height: 1280 });
	});

	it("puts a region on its own monitor", () => {
		expect(
			shareRect(
				{ kind: "region", monitor: "HDMI-A-1", x: 100, y: 50, width: 640, height: 360 },
				monitors,
			),
		).toEqual({ x: 2020, y: 50, width: 640, height: 360 });
		expect(
			shareRect(
				{ kind: "region", monitor: "gone", x: 0, y: 0, width: 10, height: 10 },
				monitors,
			),
		).toBeNull();
	});

	it("follows a window, and drops it while its workspace is hidden", () => {
		expect(shareRect({ kind: "window", address: "0x55d1c0e4a2b0" }, monitors, clients)).toEqual(
			{
				x: 1940,
				y: 40,
				width: 1200,
				height: 800,
			},
		);
		// Workspace 2 is not the one eDP-1 shows.
		expect(
			shareRect({ kind: "window", address: "0x55d1c0e4a300" }, monitors, clients),
		).toBeNull();
		expect(shareRect({ kind: "window", address: "0x1" }, monitors, clients)).toBeNull();
	});

	it("maps a monitor or a shown workspace to the whole monitor", () => {
		expect(shareRect({ kind: "screen", monitor: "eDP-1" }, monitors)).toEqual({
			x: 0,
			y: 0,
			width: 1920,
			height: 1200,
		});
		const workspaces = parseShareWorkspaces(
			JSON.stringify([
				{ id: 3, name: "3", monitor: "HDMI-A-1" },
				{ id: 2, name: "2", monitor: "eDP-1" },
			]),
		);
		expect(shareRect({ kind: "workspace", id: 3 }, monitors, [], workspaces)).toMatchObject({
			x: 1920,
			width: 1920,
		});
		expect(shareRect({ kind: "workspace", name: "2" }, monitors, [], workspaces)).toBeNull();
	});

	it("finds a window share by the size of its first frame, only when unambiguous", () => {
		expect(findWindowForFrame({ width: 1200, height: 800 }, clients, monitors)).toBe(
			"0x55d1c0e4a2b0",
		);
		// The hidden window's size never matches.
		expect(findWindowForFrame({ width: 1350, height: 1050 }, clients, monitors)).toBeNull();
		const twins = parseShareClients(
			JSON.stringify([
				{
					address: "0xa",
					at: [1920, 0],
					size: [800, 600],
					workspace: { id: 3 },
					monitor: 1,
				},
				{
					address: "0xb",
					at: [2800, 0],
					size: [800, 600],
					workspace: { id: 3 },
					monitor: 1,
				},
			]),
			monitors,
		);
		expect(findWindowForFrame({ width: 800, height: 600 }, twins, monitors)).toBeNull();
		expect(findWindowForFrame(null, clients, monitors)).toBeNull();
	});

	it("normalizes the pointer inside the share", () => {
		const rect = { x: 1940, y: 40, width: 1200, height: 800 };
		expect(isPointInRect({ x: 2540, y: 440 }, rect)).toBe(true);
		expect(isPointInRect({ x: 3140, y: 440 }, rect)).toBe(false);
		expect(normalizePointInRect({ x: 2540, y: 440 }, rect)).toEqual({ cx: 0.5, cy: 0.5 });
		expect(normalizePointInRect({ x: 0, y: 0 }, rect)).toEqual({ cx: 0, cy: 0 });
	});
});

describe("a shared window that is closed", () => {
	const shared = "0x55d1c0e4a2b0";
	const rest = JSON.stringify(
		(JSON.parse(clientsJson) as { address: string }[]).filter(
			({ address }) => address !== shared,
		),
	);
	const onClosed = vi.fn();
	const onRect = vi.fn();
	let stop: () => void = () => undefined;
	const lookAgain = () => vi.advanceTimersByTimeAsync(300);

	beforeEach(() => {
		vi.useFakeTimers();
		vi.clearAllMocks();
		hyprland.answers = { "j/monitors": monitorsJson, "j/clients": clientsJson };
	});
	afterEach(() => {
		stop();
		vi.useRealTimers();
	});

	it("is told of once", async () => {
		stop = trackHyprlandShare({ kind: "window", address: shared }, onRect, onClosed);
		await lookAgain();
		expect(onClosed).not.toHaveBeenCalled();
		hyprland.answers["j/clients"] = rest;
		await lookAgain();
		await lookAgain();
		expect(onClosed).toHaveBeenCalledTimes(1);
		expect(onRect).toHaveBeenLastCalledWith(null);
	});

	it("isn't mixed up with one that is out of sight, or with no answer", async () => {
		stop = trackHyprlandShare({ kind: "window", address: shared }, onRect, onClosed);
		await lookAgain();
		hyprland.answers["j/clients"] = clientsJson.replace('"id":3', '"id":8');
		await lookAgain();
		expect(onRect).toHaveBeenLastCalledWith(null);
		hyprland.answers["j/clients"] = null;
		await lookAgain();
		hyprland.answers = {};
		await lookAgain();
		expect(onClosed).not.toHaveBeenCalled();
	});
});
