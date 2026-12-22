import { afterEach, describe, expect, it, vi } from "vitest";

const handlers = new Map<string, () => Promise<unknown>>();
vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: () => Promise<unknown>) =>
			handlers.set(channel, handler),
	},
}));

describe("announcement feed", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.resetModules();
		handlers.clear();
	});

	it("treats a missing feed as no announcements, quietly and only once", async () => {
		const fetch = vi.fn(async () => new Response("Not Found", { status: 404 }));
		vi.stubGlobal("fetch", fetch);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const { registerAnnouncementHandlers } = await import("./announcements");
		registerAnnouncementHandlers();
		const get = handlers.get("announcements:get");
		expect(await get?.()).toBeNull();
		expect(await get?.()).toBeNull();
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(warn).not.toHaveBeenCalled();
		warn.mockRestore();
	});
});
