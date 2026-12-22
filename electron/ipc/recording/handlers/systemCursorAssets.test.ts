import { beforeEach, describe, expect, it, vi } from "vitest";

const stat = vi.fn();
const ensureSwiftHelperBinary = vi.fn(async () => "/helper");
const execFile = vi.fn(
	(_file: string, _args: string[], _options: unknown, callback: (...args: unknown[]) => void) =>
		callback(null, {
			stdout: JSON.stringify({
				arrow: {
					dataUrl: "data:image/png;base64,AA",
					hotspotX: 1,
					hotspotY: 2,
					width: 3,
					height: 4,
				},
			}),
			stderr: "",
		}),
);

vi.mock("node:fs/promises", () => ({ default: { stat } }));
vi.mock("node:child_process", () => ({ execFile }));
vi.mock("../../paths/binaries", () => ({
	ensureSwiftHelperBinary,
	getSystemCursorHelperBinaryPath: () => "/user/helper",
	getSystemCursorHelperSourcePath: () => "/app/SystemCursorAssets.swift",
}));

describe("getSystemCursorAssets", () => {
	beforeEach(() => {
		vi.resetModules();
		stat.mockReset();
		execFile.mockClear();
	});

	it("works in a packaged app that ships no Swift source", async () => {
		const platform = Object.getOwnPropertyDescriptor(process, "platform");
		Object.defineProperty(process, "platform", { value: "darwin" });
		try {
			stat.mockRejectedValue(Object.assign(new Error("missing"), { code: "ENOENT" }));
			const { getSystemCursorAssets } = await import("./systemCursorAssets");
			const first = await getSystemCursorAssets();
			expect(first.arrow?.width).toBe(3);
			await getSystemCursorAssets();
			expect(execFile).toHaveBeenCalledTimes(1);
		} finally {
			if (platform) Object.defineProperty(process, "platform", platform);
		}
	});
});
