import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { _electron } from "@playwright/test";
import { root, stopProgram } from "./harness.mjs";

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(what, look, timeoutMs = 60_000) {
	for (const end = Date.now() + timeoutMs; Date.now() < end; await wait(200)) {
		const found = await look();
		if (found) return found;
	}
	throw new Error(`${what} never came`);
}

/**
 * Starts the built app with a profile of its own, which has seen the welcome
 * screens, and with desktop control on.
 */
export async function startShowrun(dir) {
	const profile = path.join(dir, "Showrun");
	await mkdir(profile, { recursive: true });
	await writeFile(
		path.join(profile, "app-settings.json"),
		JSON.stringify({ "recordly.onboarding.v1.seen": true }),
	);
	const env = { ...process.env, SHOWRUN_AGENT_CONTROL: "47719" };
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await _electron.launch({
		executablePath: createRequire(import.meta.url)("electron"),
		args: [
			root,
			`--user-data-dir=${profile}`,
			// GitHub's Linux machines don't allow Chromium's sandbox.
			...(process.platform === "linux" ? ["--no-sandbox"] : []),
		],
		cwd: root,
		env,
		timeout: 60_000,
	});
	const child = app.process();
	const log = [];
	for (const stream of [child.stdout, child.stderr])
		stream.on("data", (data) => log.push(String(data)));
	return {
		app,
		profile,
		log: () => log.join(""),
		stop: () => stopProgram(child),
		/** The first window whose address has these words. */
		window: (words) =>
			until(`Showrun's window "${words}"`, () =>
				app.windows().find((page) => !page.isClosed() && page.url().includes(words)),
			),
		/** Every project file of this profile. */
		async projects() {
			const files = await readdir(profile, { recursive: true });
			return files
				.filter((file) => file.endsWith(".showrun"))
				.map((file) => path.join(profile, file));
		},
	};
}

/** Connects to it like an agent. A call answers with the words of the result. */
export async function connectAgent({ profile }) {
	const file = path.join(profile, "agent-control.json");
	await until("Desktop control", () => existsSync(file), 30_000);
	const client = new Client({ name: "shoot-again-test", version: "1.0.0" });
	await until("The connection", async () => {
		const { url, token } = JSON.parse(readFileSync(file, "utf8"));
		return client
			.connect(
				new StreamableHTTPClientTransport(new URL(url), {
					requestInit: { headers: { Authorization: `Bearer ${token}` } },
				}),
			)
			.then(
				() => true,
				() => false,
			);
	});
	return async (name, args = {}) => {
		const { content, isError } = await client.callTool({ name, arguments: args }, undefined, {
			timeout: 120_000,
		});
		const words = content
			.filter(({ type }) => type === "text")
			.map(({ text }) => text)
			.join("\n");
		if (isError) throw new Error(`${name}: ${words}`);
		return words;
	};
}
