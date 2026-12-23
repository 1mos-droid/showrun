import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const root = path.resolve(__dirname, "../..");

afterEach(() => {
	vi.unstubAllEnvs();
	vi.resetModules();
});

it.each([
	["nothing", {}, false, false],
	["half an account service", { VITE_SUPABASE_URL: "https://accounts.test" }, false, false],
	[
		"a share server without accounts",
		{ VITE_CLOUD_SHARE_ENDPOINT: "https://share.test/api/upload" },
		false,
		false,
	],
	[
		"everything",
		{
			VITE_SUPABASE_URL: "https://accounts.test",
			VITE_SUPABASE_PUBLISHABLE_KEY: "key",
			VITE_CLOUD_SHARE_ENDPOINT: "https://share.test/api/upload",
		},
		true,
		true,
	],
])("knows what a build with %s offers", async (_name, env, accounts, sharing) => {
	for (const name of [
		"VITE_SUPABASE_URL",
		"VITE_SUPABASE_PUBLISHABLE_KEY",
		"VITE_CLOUD_SHARE_ENDPOINT",
	])
		vi.stubEnv(name, (env as Record<string, string>)[name] ?? "");
	vi.stubEnv("DEV", false);
	vi.resetModules();
	const services = await import("./onlineServices");
	expect(services.ACCOUNTS_AVAILABLE).toBe(accounts);
	expect(services.SHARE_LINKS_AVAILABLE).toBe(sharing);
});

it("never talks to the servers or people behind Recordly", () => {
	const files = ["src", "electron"].flatMap((folder) =>
		readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })
			.filter((file) => /\.(tsx?|mjs|cjs|css|json)$/.test(file) && !/\.test\./.test(file))
			.map((file) => path.join(folder, file)),
	);
	expect(files.length).toBeGreaterThan(1_000);
	const found = files.filter((file) =>
		// The settings key recordly.dev.onboardingDismissed is a name, not an address.
		/recordly\.dev(?!\.onboardingDismissed)|recordly\.app\b|youngchen|discord\.gg|webadderall/i.test(
			readFileSync(path.join(root, file), "utf8"),
		),
	);
	expect(found).toEqual([]);
});
