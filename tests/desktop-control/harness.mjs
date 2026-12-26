import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { build } from "esbuild";

const here = import.meta.dirname;
export const root = path.resolve(here, "../..");
const electron = createRequire(import.meta.url)("electron");

function electronEnv(extra) {
	const env = { ...process.env, ...extra };
	delete env.ELECTRON_RUN_AS_NODE;
	return env;
}
// GitHub's Linux machines don't allow Chromium's sandbox.
const flags = process.platform === "linux" ? ["--no-sandbox"] : [];

/** Ends a program that was started here. On Windows its helpers would go on without it. */
export function stopProgram(child) {
	const isRunning = () => child.exitCode === null && child.signalCode === null;
	if (child.pid === undefined || !isRunning()) return;
	if (process.platform === "win32") {
		spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
		return;
	}
	child.kill();
	// The report about a test only comes when everything it started has ended.
	setTimeout(() => isRunning() && child.kill("SIGKILL"), 10_000).unref();
}

/** Bundles one of the Electron programs here, with the app's own code. */
export async function bundle(entry, outfile) {
	await build({
		entryPoints: [path.join(here, entry)],
		outfile,
		platform: "node",
		bundle: true,
		format: "cjs",
		external: ["electron", "uiohook-napi", "sherpa-onnx-node"],
		alias: { "@": path.join(root, "src") },
		define: { "import.meta.env": "{}", "import.meta.url": "__importMetaUrl" },
		banner: {
			js: 'const __importMetaUrl = require("node:url").pathToFileURL(__filename).href;',
		},
		logLevel: "warning",
	});
	return outfile;
}

export function run(command, args, options = {}) {
	return new Promise((resolve, reject) => {
		const { timeout = 60_000, ...rest } = options;
		const child = spawn(command, args, { stdio: "inherit", ...rest });
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new Error(`${path.basename(command)} took longer than ${timeout} ms`));
		}, timeout);
		child.on("error", reject);
		child.on("exit", (code, signal) => {
			clearTimeout(timer);
			if (code === 0) resolve();
			else reject(new Error(`${path.basename(command)} ended with ${signal ?? code}`));
		});
	});
}

/** Starts Taskbook and waits until its window is up. */
export async function startTaskbook(dir, settings = {}) {
	await mkdir(dir, { recursive: true });
	const log = path.join(dir, "taskbook.jsonl");
	await rm(log, { force: true });
	const child = spawn(electron, [path.join(here, "app/main.cjs"), ...flags], {
		stdio: ["ignore", "inherit", "inherit"],
		env: electronEnv({
			TASKBOOK: JSON.stringify({
				position: [40, 60],
				userData: path.join(dir, "taskbook-profile"),
				...settings,
				log,
			}),
		}),
	});
	const stop = () => stopProgram(child);
	for (let i = 0; i < 300; i++) {
		if (existsSync(log) && readFileSync(log, "utf8").includes('"type":"ready"'))
			return { log, stop, child };
		if (child.exitCode !== null) throw new Error("Taskbook closed before its window was up");
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	stop();
	throw new Error("Taskbook's window never came up");
}

/** How to start one of the bundled Electron programs. */
export const electronProgram = (file, env, profile) => ({
	command: electron,
	args: [`--user-data-dir=${profile}`, file, ...flags],
	env: electronEnv(env),
});

/** Runs one of them to its end. */
export async function runElectron(file, extra, { profile, timeout }) {
	const { command, args, env } = electronProgram(file, extra, profile);
	await run(command, args, { env, timeout });
}
