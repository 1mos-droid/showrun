import { describe, expect, it } from "vitest";
import { PHONE_IDS as SERVER_PHONE_IDS } from "../../services/recordly-mcp/demo.mjs";
import { browserIdentity, PHONE_IDS, PHONES, phoneDevice, videoSize } from "./devices";

describe("built-in phones", () => {
	it("are the ones the agent server offers", () => {
		expect([...SERVER_PHONE_IDS]).toEqual(PHONE_IDS);
		expect(new Set(PHONE_IDS).size).toBe(PHONES.length);
	});

	it("make videos of even sizes that H.264 can take", () => {
		for (const phone of PHONES) {
			const size = videoSize(phone);
			expect(size.width % 2).toBe(0);
			expect(size.height % 2).toBe(0);
			expect(size.height).toBeGreaterThan(size.width);
			// Sharp enough for a 1080 × 1920 export, and no larger than its spike measured.
			expect(size.width).toBeGreaterThanOrEqual(1080);
			expect(size.width).toBeLessThanOrEqual(1200);
		}
	});

	it("are found by id only", () => {
		expect(phoneDevice("rounded-notch")?.style).toBe("ios");
		expect(phoneDevice("Rounded, notch")).toBeUndefined();
		expect(phoneDevice(undefined)).toBeUndefined();
	});

	it("tell frameworks which look to use", () => {
		const ios = browserIdentity("ios", "150");
		// Flutter takes iOS from navigator.platform, and Android from the user agent.
		expect(ios.platform).toBe("iPhone");
		expect(ios.userAgent).toContain("iPhone");
		const android = browserIdentity("android", "150");
		expect(android.userAgent).toContain("Android");
		expect(android.userAgent).toContain("Chrome/150.");
		expect(android.userAgentMetadata?.mobile).toBe(true);
	});
});
