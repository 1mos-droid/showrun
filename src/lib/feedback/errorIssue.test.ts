import { beforeEach, expect, it, vi } from "vitest";
import { errorIssueLog, errorIssueUrl } from "./errorIssue";

beforeEach(() => {
	vi.stubGlobal("navigator", { platform: "Win32" });
	return () => vi.unstubAllGlobals();
});

it.each([
	"x".repeat(20_000),
	"エラー".repeat(2_000),
	"%&=\n".repeat(3_000),
])("keeps a long error within what Windows can open", (error) => {
	const url = errorIssueUrl(error, "export");
	expect(url.length).toBeLessThanOrEqual(2_000);
	const body = new URL(url).searchParams.get("body") ?? "";
	expect(body).toContain("…");
	expect(body).toContain("Win32, export");
});

it("keeps a short error whole and uses its first line as the title", () => {
	const url = new URL(errorIssueUrl("Could not save.\nDisk is full.", "save"));
	expect(url.searchParams.get("title")).toBe("Error: Could not save.");
	expect(url.searchParams.get("body")).toContain("Could not save.\nDisk is full.");
});

it("keeps the end of a long log", () => {
	const log = errorIssueLog(`${"a".repeat(40_000)}the cause`);
	expect(log).toHaveLength(30_000);
	expect(log.endsWith("the cause")).toBe(true);
	expect(errorIssueLog("short")).toBe("short");
});
