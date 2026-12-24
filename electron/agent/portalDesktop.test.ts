import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
	BUTTON_CODES,
	charKeysym,
	chordKeysyms,
	PortalDesktop,
	type PortalHelper,
	type PortalImage,
	startPortalHelper,
	streamMonitors,
} from "./portalDesktop";

const STREAMS = [
	{ node: 51, position: [0, 0] as [number, number], size: [1920, 1080] as [number, number] },
	{ node: 52, position: [1920, 0] as [number, number], size: [1280, 720] as [number, number] },
];

function fakeHelper(streams = STREAMS) {
	const sent: Record<string, unknown>[] = [];
	const helper: PortalHelper = {
		ready: Promise.resolve(streams),
		send: vi.fn(async (command) => {
			sent.push(command);
			return command.op === "screenshot" ? { ok: true, path: "/tmp/shot.png" } : { ok: true };
		}),
		close: vi.fn(),
	};
	return { helper, sent };
}

function fakeImage(width: number, height: number, log: string[]): PortalImage {
	return {
		width,
		height,
		crop: (rect) => {
			log.push(`crop ${rect.x},${rect.y} ${rect.width}x${rect.height}`);
			return fakeImage(rect.width, rect.height, log);
		},
		resize: (size) => {
			log.push(`resize ${size.width}x${size.height}`);
			return fakeImage(size.width, size.height, log);
		},
		toPNG: () => Buffer.from(`png ${width}x${height}`),
		toJPEG: (quality) => Buffer.from(`jpeg ${width}x${height} ${quality}`),
	};
}

function make(streams = STREAMS) {
	const { helper, sent } = fakeHelper(streams);
	const startHelper = vi.fn(() => helper);
	const images: string[] = [];
	const removed: string[] = [];
	const desktop = new PortalDesktop({
		startHelper,
		// A whole-desktop screenshot at twice the logical size, as a HiDPI desktop gives.
		decodeImage: () => fakeImage(6400, 2160, images),
		readFile: async () => Buffer.from("image"),
		removeFile: async (path) => {
			removed.push(path);
		},
		sleep: async () => undefined,
	});
	return { desktop, sent, startHelper, helper, images, removed };
}

describe("keysyms", () => {
	it("uses Latin-1 code points and the Unicode range beyond", () => {
		expect(charKeysym("a")).toBe(0x61);
		expect(charKeysym("A")).toBe(0x41);
		expect(charKeysym("é")).toBe(0xe9);
		expect(charKeysym("€")).toBe(0x010020ac);
		expect(charKeysym("😀")).toBe(0x0101f600);
		expect(charKeysym("\n")).toBe(0xff0d);
		expect(charKeysym("\t")).toBe(0xff09);
	});

	it("presses chords with left-hand modifiers", () => {
		expect(chordKeysyms({ modifiers: ["ctrl", "shift"], key: "t" })).toEqual({
			modifiers: [0xffe3, 0xffe1],
			key: 0x74,
		});
		expect(chordKeysyms({ modifiers: ["super"], key: "enter" }).key).toBe(0xff0d);
		expect(chordKeysyms({ modifiers: [], key: "f5" }).key).toBe(0xffc2);
		expect(chordKeysyms({ modifiers: [], key: "pagedown" }).key).toBe(0xff56);
	});
});

describe("streamMonitors", () => {
	it("names screens in order and keeps the compositor's layout", () => {
		const monitors = streamMonitors(STREAMS);
		expect(monitors.map((m) => [m.name, m.x, m.width, m.node])).toEqual([
			["screen-1", 0, 1920, 51],
			["screen-2", 1920, 1280, 52],
		]);
		expect(monitors[0].imageScale).toBeCloseTo(1568 / 1920);
	});

	it("lines up screens the portal gave no position", () => {
		const monitors = streamMonitors([
			{ node: 1, size: [1000, 800] },
			{ node: 2, size: [500, 400] },
		]);
		expect(monitors.map((m) => [m.x, m.y])).toEqual([
			[0, 0],
			[1000, 0],
		]);
	});
});

describe("PortalDesktop", () => {
	it("moves the pointer on the screen under each point, in that screen's coordinates", async () => {
		const { desktop, sent } = make();
		await desktop.moveTo({ x: 2000, y: 100 });
		const moves = sent.filter((command) => command.op === "move");
		expect(moves.at(-1)).toEqual({ op: "move", stream: 52, x: 80, y: 100 });
		// The glide starts in the first screen's middle and crosses to the second.
		expect(moves[0]).toMatchObject({ stream: 51 });
		expect(await desktop.cursor()).toEqual({ x: 2000, y: 100 });
		expect((await desktop.monitor()).name).toBe("screen-2");
	});

	it("keeps the pointer on a screen when a point falls between them", async () => {
		const { desktop, sent } = make();
		await desktop.moveTo({ x: 2500, y: 1000 });
		expect(sent.at(-1)).toEqual({ op: "move", stream: 52, x: 580, y: 719 });
	});

	it("clicks, drags, scrolls, types and presses keys", async () => {
		const { desktop, sent } = make();
		await desktop.click("right", 2);
		await desktop.scroll(1, -2);
		await desktop.typeText("Hi\r\n");
		await desktop.pressKeys("ctrl+s");
		const steps = sent.filter((command) => command.op !== "move");
		expect(steps).toEqual([
			{ op: "button", button: BUTTON_CODES.right, pressed: true },
			{ op: "button", button: BUTTON_CODES.right, pressed: false },
			{ op: "button", button: BUTTON_CODES.right, pressed: true },
			{ op: "button", button: BUTTON_CODES.right, pressed: false },
			{ op: "axis", horizontal: false, steps: -1 },
			{ op: "axis", horizontal: true, steps: 1 },
			{ op: "axis", horizontal: false, steps: -1 },
			{ op: "keysym", keysym: 0x48, pressed: true },
			{ op: "keysym", keysym: 0x48, pressed: false },
			{ op: "keysym", keysym: 0x69, pressed: true },
			{ op: "keysym", keysym: 0x69, pressed: false },
			{ op: "keysym", keysym: 0xff0d, pressed: true },
			{ op: "keysym", keysym: 0xff0d, pressed: false },
			{ op: "keysym", keysym: 0xffe3, pressed: true },
			{ op: "keysym", keysym: 0x73, pressed: true },
			{ op: "keysym", keysym: 0x73, pressed: false },
			{ op: "keysym", keysym: 0xffe3, pressed: false },
		]);
		sent.length = 0;
		await desktop.drag({ x: 10, y: 10 }, { x: 50, y: 60 });
		const buttons = sent.filter((command) => command.op === "button");
		expect(buttons).toEqual([
			{ op: "button", button: 272, pressed: true },
			{ op: "button", button: 272, pressed: false },
		]);
		expect(sent.at(-2)).toEqual({ op: "move", stream: 51, x: 50, y: 60 });
	});

	it("cuts each screen out of the whole-desktop screenshot and removes the file", async () => {
		const { desktop, images, removed } = make();
		const second = await desktop.monitor("screen-2");
		const shot = await desktop.screenshot(second, { scale: 0.5, format: "jpeg", quality: 60 });
		expect(images).toEqual(["crop 3840,0 2560x1440", "resize 640x360"]);
		expect(String(shot)).toBe("jpeg 640x360 60");
		expect(removed).toEqual(["/tmp/shot.png"]);
	});

	it("cuts out the shared screen when the person shared one of two", async () => {
		const images: string[] = [];
		const { helper } = fakeHelper([{ node: 52, position: [1920, 0], size: [1280, 720] }]);
		const desktop = new PortalDesktop({
			startHelper: () => helper,
			// Both screens are in the screenshot, though only the second is shared.
			desktopBounds: () => ({ x: 0, y: 0, width: 3200, height: 1080 }),
			decodeImage: () => fakeImage(6400, 2160, images),
			readFile: async () => Buffer.from("image"),
			removeFile: async () => undefined,
			sleep: async () => undefined,
		});
		await desktop.screenshot(await desktop.monitor("screen-1"), { scale: 0.5 });
		expect(images).toEqual(["crop 3840,0 2560x1440", "resize 640x360"]);
	});

	it("takes the whole shot as it is when one screen is the whole desktop", async () => {
		const images: string[] = [];
		const { helper } = fakeHelper([{ node: 51, position: [0, 0], size: [1920, 1080] }]);
		const desktop = new PortalDesktop({
			startHelper: () => helper,
			desktopBounds: () => null,
			decodeImage: () => fakeImage(1920, 1080, images),
			readFile: async () => Buffer.from("image"),
			removeFile: async () => undefined,
			sleep: async () => undefined,
		});
		await desktop.screenshot(await desktop.monitor(), { scale: 1 });
		expect(images).toEqual(["resize 1920x1080"]);
	});

	it("starts the helper again after it crashed", async () => {
		let alive = true;
		const crashed: PortalHelper = {
			ready: Promise.resolve(STREAMS),
			send: vi.fn(async () => {
				alive = false;
				throw new Error("The portal helper stopped");
			}),
			close: vi.fn(),
			alive: () => alive,
		};
		const { helper, sent } = fakeHelper();
		const startHelper = vi.fn().mockReturnValueOnce(crashed).mockReturnValue(helper);
		const desktop = new PortalDesktop({
			startHelper,
			decodeImage: () => fakeImage(1, 1, []),
			sleep: async () => undefined,
		});
		await expect(desktop.click("left", 1)).rejects.toThrow("stopped");
		await desktop.click("left", 1);
		expect(startHelper).toHaveBeenCalledTimes(2);
		expect(sent).toHaveLength(2);
	});

	it("says windows can't be listed or brought forward here", async () => {
		const { desktop } = make();
		expect(await desktop.windows()).toEqual([]);
		await expect(desktop.focusWindow("x")).rejects.toThrow(/Wayland/);
		expect(desktop.sourcePicker).toBe("system");
	});

	it("does not show the system dialog again right after it was declined", async () => {
		let now = 0;
		const declined: PortalHelper = {
			ready: Promise.reject(new Error("Remote control was declined in the system dialog")),
			send: vi.fn(),
			close: vi.fn(),
		};
		declined.ready.catch(() => undefined);
		const { helper } = fakeHelper();
		const startHelper = vi.fn().mockReturnValueOnce(declined).mockReturnValue(helper);
		const desktop = new PortalDesktop({
			startHelper,
			decodeImage: () => fakeImage(1, 1, []),
			now: () => now,
			sleep: async () => undefined,
		});
		await expect(desktop.monitors()).rejects.toThrow("declined");
		now = 10_000;
		await expect(desktop.monitors()).rejects.toThrow(/turn Desktop control off and on/);
		now = 70_000;
		expect((await desktop.monitors()).length).toBe(2);
		expect(startHelper).toHaveBeenCalledTimes(2);
	});
});

function fakeChild() {
	const child = new EventEmitter() as EventEmitter & {
		stdin: PassThrough;
		stdout: PassThrough;
		stderr: PassThrough;
		kill: () => void;
		lines: string[];
	};
	child.stdin = new PassThrough();
	child.stdout = new PassThrough();
	child.stderr = new PassThrough();
	child.lines = [];
	child.kill = vi.fn();
	child.stdin.on("data", (chunk: Buffer) => {
		for (const line of chunk.toString().split("\n").filter(Boolean)) {
			child.lines.push(line);
			const { id, op } = JSON.parse(line);
			child.stdout.write(
				op === "screenshot"
					? `${JSON.stringify({ id, ok: true, path: "/tmp/a.png" })}\n`
					: op === "fly"
						? `${JSON.stringify({ id, error: "bad command" })}\n`
						: `${JSON.stringify({ id, ok: true })}\n`,
			);
		}
	});
	return child;
}

describe("startPortalHelper", () => {
	it("waits for the session, then answers each command by id", async () => {
		const child = fakeChild();
		const helper = startPortalHelper("helper", () => child as never);
		child.stdout.write(`${JSON.stringify({ ready: true, streams: STREAMS })}\n`);
		expect(await helper.ready).toEqual(STREAMS);
		expect(await helper.send({ op: "screenshot" })).toMatchObject({ path: "/tmp/a.png" });
		await expect(helper.send({ op: "fly" })).rejects.toThrow("bad command");
		expect(child.lines.map((line) => JSON.parse(line).id)).toEqual([1, 2]);
	});

	it("explains a declined dialog and a missing portal", async () => {
		const declined = fakeChild();
		const helper = startPortalHelper("helper", () => declined as never);
		declined.emit("exit", 4);
		await expect(helper.ready).rejects.toThrow("declined");

		const missing = fakeChild();
		const other = startPortalHelper("helper", () => missing as never);
		missing.stderr.write("ERROR:xdg-desktop-portal has no RemoteDesktop interface\n");
		await new Promise((resolve) => setImmediate(resolve));
		missing.emit("exit", 1);
		await expect(other.ready).rejects.toThrow("no RemoteDesktop interface");
	});

	it("gives up when nobody answers the dialog", async () => {
		const child = fakeChild();
		const helper = startPortalHelper("helper", () => child as never, 10);
		await expect(helper.ready).rejects.toThrow("Nobody answered");
	});
});
