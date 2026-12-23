import { afterEach, expect, it, vi } from "vitest";
import { isSupportErrorReport } from "../../../services/supabase/functions/_shared/appErrorReport";
import { buildErrorReport, reportError } from "./errorReporting";

vi.mock("./diagnostics", async (original) => ({
	...(await original<typeof import("./diagnostics")>()),
	collectFeedbackDiagnostics: async () =>
		JSON.stringify({ appVersion: "1.4.0", logs: ["error: decoder unavailable"] }),
}));
const services = vi.hoisted(() => ({ accounts: true }));
vi.mock("@/shared/onlineServices", () => ({
	get ACCOUNTS_AVAILABLE() {
		return services.accounts;
	},
}));
afterEach(() => {
	services.accounts = true;
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});
it("includes actual logs and the redacted failure without requiring sign-in", async () => {
	const report = await buildErrorReport(
		"Failed /Volumes/Private Drive/video.mp4 secret=x",
		"project-load",
	);
	expect(isSupportErrorReport(report)).toBe(true);
	expect(report.error).not.toContain("Private");
	expect(JSON.parse(report.logs).logs).toContain("error: decoder unavailable");
});
it("sends the log snapshot and only confirms explicit server success", async () => {
	vi.stubEnv("VITE_SUPABASE_URL", "https://support.example.test");
	vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "public-key");
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(new Response("{}", { status: 200 }))
		.mockResolvedValueOnce(new Response('{"success":true}'));
	vi.stubGlobal("fetch", fetch);
	await expect(reportError("Failed", "notification")).rejects.toThrow("Could not send");
	expect(await reportError("Failed", "notification")).toBe("sent");
	const options = fetch.mock.calls[1][1];
	expect(options.credentials).toBe("omit");
	expect(options.headers.Authorization).toBeUndefined();
	expect(JSON.parse(options.body)).toMatchObject({
		schemaVersion: 2,
		error: "Failed",
		context: "notification",
	});
	expect(JSON.parse(JSON.parse(options.body).logs).logs).toHaveLength(1);
});

it("opens a report on GitHub when there is no support service", async () => {
	services.accounts = false;
	const fetch = vi.fn();
	const openExternalUrl = vi.fn().mockResolvedValue({ success: true });
	const writeClipboardText = vi.fn().mockResolvedValue({ success: true });
	vi.stubGlobal("fetch", fetch);
	vi.stubGlobal("navigator", { platform: "Linux x86_64", userAgent: "test" });
	vi.stubGlobal("window", { electronAPI: { openExternalUrl, writeClipboardText } });
	expect(await reportError("Failed /Volumes/Private Drive/video.mp4", "export")).toBe("opened");
	expect(fetch).not.toHaveBeenCalled();
	const url = new URL(openExternalUrl.mock.calls[0][0]);
	expect(`${url.origin}${url.pathname}`).toBe("https://github.com/1mos-droid/showrun/issues/new");
	expect(url.searchParams.get("title")).toMatch(/^Error: Failed/);
	expect(url.searchParams.get("body")).toContain("Linux x86_64, export");
	expect(url.href).not.toContain("Private");
	// The log goes to the clipboard, never into the address.
	expect(url.href).not.toContain("decoder");
	expect(writeClipboardText.mock.calls[0][0]).toContain("decoder unavailable");
	openExternalUrl.mockResolvedValue({ success: false, error: "No browser" });
	await expect(reportError("Failed", "export")).rejects.toThrow("No browser");
});
