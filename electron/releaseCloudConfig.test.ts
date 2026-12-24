import { describe, expect, it } from "vitest";
// @ts-expect-error This release helper is plain JavaScript.
import {
	releaseCloudConfigErrors,
	releaseUsesCloud,
} from "../scripts/check-release-cloud-config.mjs";

const valid = {
	VITE_CLOUD_SHARE_ENDPOINT: "https://share.showrun.test/api/upload",
	VITE_SUPABASE_URL: "https://project.supabase.co",
	VITE_SUPABASE_PUBLISHABLE_KEY: `sb_publishable_${"a".repeat(24)}`,
	RECORDLY_WALLPAPER_SEARCH_URL: "https://wallpapers.showrun.test",
};

describe("production release cloud configuration", () => {
	it("accepts explicit public production settings", () => {
		expect(releaseUsesCloud(valid)).toBe(true);
		expect(releaseCloudConfigErrors(valid)).toEqual([]);
	});
	it.each([
		{},
		Object.fromEntries(Object.keys(valid).map((name) => [name, " "])),
	])("accepts a release without any online service", (env) => {
		expect(releaseUsesCloud(env)).toBe(false);
		expect(releaseCloudConfigErrors(env)).toEqual([]);
	});
	it.each(Object.entries(valid))("rejects half a service: only %s", (name, value) => {
		expect(releaseCloudConfigErrors({ [name]: value })).toHaveLength(3);
	});
	it.each([
		["VITE_CLOUD_SHARE_ENDPOINT", "https://recordly.dev/api/upload"],
		["VITE_CLOUD_SHARE_ENDPOINT", "https://videos.recordly.dev./api/upload"],
		[
			"VITE_CLOUD_SHARE_ENDPOINT",
			"https://recordly-share-staging.youngchen3442.workers.dev/api/upload",
		],
		["VITE_SUPABASE_URL", "https://kgmqmaivltdolfzjrjjs.supabase.co"],
		["RECORDLY_WALLPAPER_SEARCH_URL", "https://wallpapers.recordly.dev."],
	])("never points a Showrun release at Recordly: %s=%s", (name, value) => {
		expect(releaseCloudConfigErrors({ ...valid, [name]: value })).toEqual([
			`${name} points to a server of Recordly, not of Showrun.`,
		]);
	});
	it.each([
		"",
		"http://localhost:8787/api/upload",
		"https://share.showrun.test/other",
		"https://share.showrun.test/api/upload?token=private",
		"https://user:secret@share.showrun.test/api/upload",
	])("rejects a missing, staging or unsafe endpoint: %s", (endpoint) => {
		expect(
			releaseCloudConfigErrors({ ...valid, VITE_CLOUD_SHARE_ENDPOINT: endpoint }),
		).not.toEqual([]);
	});
	it("rejects missing and secret auth keys without printing their values", () => {
		for (const key of [
			"",
			"sb_secret_do-not-print",
			"sb_publishable_YOUR_KEY",
			jwt("service_role"),
		]) {
			const errors = releaseCloudConfigErrors({
				...valid,
				VITE_SUPABASE_PUBLISHABLE_KEY: key,
			});
			expect(errors.length).toBeGreaterThan(0);
			if (key) expect(errors.join()).not.toContain(key);
		}
	});
	it.each([
		"",
		"http://wallpapers.showrun.test",
		"https://wallpapers.showrun.test/v1/photos",
		"https://wallpapers.showrun.test/?key=secret",
	])("requires a safe wallpaper search service: %j", (address) => {
		expect(
			releaseCloudConfigErrors({ ...valid, RECORDLY_WALLPAPER_SEARCH_URL: address }),
		).not.toEqual([]);
	});
	it("supports existing anon keys", () => {
		expect(
			releaseCloudConfigErrors({ ...valid, VITE_SUPABASE_PUBLISHABLE_KEY: jwt("anon") }),
		).toEqual([]);
	});
	it.each([
		"http://localhost:54321",
		"https://YOUR_PROJECT_REF.supabase.co",
		"https://auth.test/path",
	])("rejects invalid production auth configuration: %s", (url) => {
		expect(releaseCloudConfigErrors({ ...valid, VITE_SUPABASE_URL: url })).not.toEqual([]);
	});
});

function jwt(role: string) {
	return `header.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.signature`;
}
