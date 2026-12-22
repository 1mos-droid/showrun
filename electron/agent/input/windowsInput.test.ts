import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
	createWindowsInput,
	startWindowsHelper,
	WINDOWS_INPUT_SCRIPT,
	windowsHandle,
	windowsKeysCommand,
} from "./windowsInput";

/** A stand-in for the PowerShell helper that answers each line. */
function fakeChild(answer: (line: string) => string | null = () => "ok") {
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
	child.kill = vi.fn(() => child.emit("exit", 0));
	let pending = "";
	child.stdin.on("data", (chunk: Buffer) => {
		pending += chunk.toString();
		let newline = pending.indexOf("\n");
		while (newline >= 0) {
			const line = pending.slice(0, newline);
			pending = pending.slice(newline + 1);
			child.lines.push(line);
			const reply = answer(line);
			if (reply !== null) child.stdout.write(`${reply}\r\n`);
			newline = pending.indexOf("\n");
		}
	});
	setImmediate(() => child.stdout.write("ready\r\n"));
	return child;
}

describe("Windows key chords", () => {
	it("maps keys to virtual-key codes", () => {
		expect(windowsKeysCommand({ modifiers: ["ctrl", "shift"], key: "t" })).toBe(
			"keys 17,16 84 0",
		);
		expect(windowsKeysCommand({ modifiers: [], key: "enter" })).toBe("keys - 13 0");
		expect(windowsKeysCommand({ modifiers: ["super"], key: "e" })).toBe("keys 91 69 0");
		expect(windowsKeysCommand({ modifiers: ["alt"], key: "f4" })).toBe("keys 18 115 0");
		// Plus is shift and the = key, or a lone "+" would type "=".
		expect(windowsKeysCommand({ modifiers: ["ctrl"], key: "+" })).toBe("keys 17,16 187 0");
		expect(windowsKeysCommand({ modifiers: [], key: "+" })).toBe("keys 16 187 0");
		expect(windowsKeysCommand({ modifiers: [], key: "=" })).toBe("keys - 187 0");
	});

	it("marks the keys Windows would read as the number pad", () => {
		expect(windowsKeysCommand({ modifiers: [], key: "delete" })).toBe("keys - 46 1");
		expect(windowsKeysCommand({ modifiers: ["shift"], key: "end" })).toBe("keys 16 35 1");
	});

	it("refuses keys it has no code for", () => {
		expect(() => windowsKeysCommand({ modifiers: [], key: "é" })).toThrow();
	});

	it("reads the window handle from a source id", () => {
		expect(windowsHandle("window:132456:0")).toBe("132456");
		expect(() => windowsHandle("screen:1:0")).toThrow();
	});
});

describe("Windows input helper", () => {
	it("is one script with no outside programs", () => {
		expect(WINDOWS_INPUT_SCRIPT).toContain("SendInput");
		expect(WINDOWS_INPUT_SCRIPT).toContain("SetProcessDpiAwarenessContext");
		// -EncodedCommand has to fit on a Windows command line.
		expect(Buffer.from(WINDOWS_INPUT_SCRIPT, "utf16le").toString("base64").length).toBeLessThan(
			30_000,
		);
	});

	it("sends one line per action and waits for each answer", async () => {
		const child = fakeChild();
		const sleep = vi.fn(async () => undefined);
		const input = createWindowsInput({
			toNative: ({ x, y }) => ({ x: x * 1.25, y: y * 1.25 }),
			helper: () => startWindowsHelper(() => child as never),
			sleep,
		});
		await input.glide(
			[
				{ x: 8, y: 8 },
				{ x: 80, y: 40 },
			],
			16,
		);
		await input.button("left", "click", 2);
		await input.button("right", "down");
		await input.scroll(0, -3);
		await input.type("Hi\nthere");
		await input.keys({ modifiers: ["ctrl"], key: "s" });
		await input.focus({
			address: "window:4242:0",
			appClass: "",
			title: "Notes",
			monitor: "",
			workspace: "",
			focused: false,
		});
		expect(child.lines).toEqual([
			"move 10 10",
			"move 100 50",
			"button 2 4 click 2",
			"button 8 16 down 1",
			"wheel 0 -3",
			`text ${Buffer.from("Hi\nthere").toString("base64")}`,
			"keys 17 83 0",
			"focus 4242",
		]);
		expect(sleep).toHaveBeenCalledOnce();
		input.close?.();
	});

	it("passes on the helper's errors", async () => {
		const child = fakeChild((line) =>
			line.startsWith("focus") ? "err That window has closed" : "ok",
		);
		const helper = startWindowsHelper(() => child as never);
		await expect(helper.send("focus 1")).rejects.toThrow("That window has closed");
		await expect(helper.send("move 1 1")).resolves.toBeUndefined();
	});

	it("starts a new helper after one stops", async () => {
		const children = [fakeChild(() => null), fakeChild()];
		const spawned = vi.fn(() => children.shift() as never);
		const input = createWindowsInput({
			toNative: (point) => point,
			helper: () => startWindowsHelper(spawned),
		});
		const first = input.scroll(0, 1);
		await new Promise((resolve) => setImmediate(resolve));
		await new Promise((resolve) => setImmediate(resolve));
		(spawned.mock.results[0].value as EventEmitter).emit("exit", 1);
		await expect(first).rejects.toThrow("stopped");
		await expect(input.scroll(0, 1)).resolves.toBeUndefined();
		expect(spawned).toHaveBeenCalledTimes(2);
	});

	it("gives up on a helper that stops answering, so the next action starts a new one", async () => {
		const stuck = fakeChild(() => null);
		const helper = startWindowsHelper(() => stuck as never, 1000, 20);
		await expect(helper.send("move 1 1")).rejects.toThrow("stopped answering");
		await expect(helper.send("move 1 1")).rejects.toThrow("stopped answering");
	});

	it("treats a write to a helper that just exited as stopped", async () => {
		const child = fakeChild();
		const helper = startWindowsHelper(() => child as never);
		await helper.send("move 1 1");
		child.stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
		await expect(helper.send("move 2 2")).rejects.toThrow("stopped");
	});

	it("gives up on a helper that never starts", async () => {
		const child = fakeChild();
		child.stdout.write = () => true;
		const helper = startWindowsHelper(() => child as never, 20);
		await expect(helper.send("move 1 1")).rejects.toThrow("did not start");
	});
});
