import { describe, expect, it, vi } from "vitest";
import { keepLineHelper, startLineHelper } from "./lineHelper";
import { fakeHelperProcess } from "./lineHelper.fixture";

const start = (
	child: ReturnType<typeof fakeHelperProcess>,
	times: { startTimeoutMs?: number; commandTimeoutMs?: number } = {},
) => startLineHelper({ name: "test helper", spawn: () => child, ...times });
const turn = () => new Promise((resolve) => setImmediate(resolve));

describe("a helper that answers line by line", () => {
	it("passes on the helper's errors", async () => {
		const helper = start(
			fakeHelperProcess((line) =>
				line.startsWith("focus") ? "err That window has closed" : "ok",
			),
		);
		await expect(helper.send("focus 1")).rejects.toThrow("That window has closed");
		await expect(helper.send("move 1 1")).resolves.toBeUndefined();
	});

	it("gives up on a helper that stops answering", async () => {
		const helper = start(
			fakeHelperProcess(() => null),
			{ commandTimeoutMs: 20 },
		);
		await expect(helper.send("x")).rejects.toThrow("The test helper stopped answering");
		await expect(helper.send("x")).rejects.toThrow("stopped answering");
	});

	it("treats a write to a helper that just exited as stopped", async () => {
		const child = fakeHelperProcess();
		const helper = start(child);
		await helper.send("move 1 1");
		child.stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
		await expect(helper.send("move 2 2")).rejects.toThrow("stopped");
	});

	it("gives up on a helper that never starts", async () => {
		const child = fakeHelperProcess();
		child.stdout.write = () => true;
		await expect(start(child, { startTimeoutMs: 20 }).send("x")).rejects.toThrow(
			"did not start",
		);
	});
});

describe("keeping a helper", () => {
	it("starts it with the first line, once, and closes it", async () => {
		const child = fakeHelperProcess();
		const begin = vi.fn(async () => start(child));
		const kept = keepLineHelper(begin);
		expect(begin).not.toHaveBeenCalled();
		await Promise.all([kept.send("a"), kept.send("b")]);
		expect(child.lines).toEqual(["a", "b"]);
		expect(begin).toHaveBeenCalledTimes(1);
		kept.close();
		await turn();
		expect(child.kill).toHaveBeenCalled();
	});

	it("starts a new one after the last one stopped, but not after an ordinary error", async () => {
		const first = fakeHelperProcess((line) => (line === "bad" ? "err No such key" : null));
		const children = [first, fakeHelperProcess()];
		const begin = vi.fn(() => start(children.shift() as typeof first));
		const kept = keepLineHelper(begin);
		await expect(kept.send("bad")).rejects.toThrow("No such key");
		expect(begin).toHaveBeenCalledTimes(1);
		const hanging = kept.send("scroll");
		await turn();
		first.emit("exit", 1);
		await expect(hanging).rejects.toThrow("stopped");
		await expect(kept.send("scroll")).resolves.toBeUndefined();
		expect(begin).toHaveBeenCalledTimes(2);
	});

	it("tries again when the helper could not be started at all", async () => {
		const begin = vi
			.fn<() => Promise<ReturnType<typeof startLineHelper>>>()
			.mockRejectedValueOnce(new Error("Could not start: swiftc is missing"))
			.mockResolvedValueOnce(start(fakeHelperProcess()));
		const kept = keepLineHelper(begin);
		await expect(kept.send("a")).rejects.toThrow("swiftc is missing");
		await expect(kept.send("a")).resolves.toBeUndefined();
	});
});
