import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ endpoint: "" }));
vi.mock("@/components/video-editor/cloud/endpoint", () => ({
	get CLOUD_SHARE_ENDPOINT() {
		return state.endpoint;
	},
}));
vi.mock("@/contexts/I18nContext", () => ({
	useScopedT: () => (_key: string, fallback: string) => fallback,
}));

import { LegalLinks } from "./LegalLinks";

describe("legal links come from the service that runs the accounts", () => {
	it.each([
		"",
		"not a URL",
		"file:///private/policies",
		"javascript:alert(1)",
		"https://user:pass@cloud.test/api/upload",
	])("shows none without a usable service: %s", (endpoint) => {
		state.endpoint = endpoint;
		expect(renderToStaticMarkup(<LegalLinks consent />)).toBe("");
		expect(renderToStaticMarkup(<LegalLinks />)).toBe("");
	});
	it.each([
		"https://self-host.test/api/upload",
		"http://localhost:8787/api/upload",
	])("preserves the configured policy origin for %s", (endpoint) => {
		state.endpoint = endpoint;
		const origin = new URL(endpoint).origin;
		expect(renderToStaticMarkup(<LegalLinks consent />)).toContain(`href="${origin}/terms"`);
		expect(renderToStaticMarkup(<LegalLinks />)).toContain(`href="${origin}/billing"`);
	});
});
