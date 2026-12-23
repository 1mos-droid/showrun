import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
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

/** On a Mac both programs would be called Electron, so Taskbook gets an app of its own. */
async function taskbookProgram(dir) {
	if (process.platform !== "darwin") return electron;
	const bundled = path.resolve(electron, "../../..");
	const copy = path.join(dir, "Taskbook.app");
	await cp(bundled, copy, { recursive: true, verbatimSymlinks: true });
	const plist = path.join(copy, "Contents/Info.plist");
	for (const [key, value] of [
		["CFBundleName", "Taskbook"],
		["CFBundleDisplayName", "Taskbook"],
		["CFBundleIdentifier", "test.showrun.taskbook"],
	])
		await run("plutil", ["-replace", key, "-string", value, plist]);
	await run("codesign", ["--force", "--deep", "--sign", "-", copy]);
	return path.join(copy, "Contents/MacOS/Electron");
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
	const program = await taskbookProgram(dir);
	const child = spawn(program, [path.join(here, "app/main.cjs"), ...flags], {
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
	let gone = false;
	child.on("exit", () => {
		gone = true;
	});
	const stop = () => {
		if (!gone) child.kill();
	};
	for (let i = 0; i < 300; i++) {
		if (existsSync(log) && readFileSync(log, "utf8").includes('"type":"ready"'))
			return { log, stop, child };
		if (gone) throw new Error("Taskbook closed before its window was up");
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	stop();
	throw new Error("Taskbook's window never came up");
}

/** Runs one of the bundled Electron programs to its end. */
export async function runElectron(file, env, { profile, timeout }) {
	await run(electron, [`--user-data-dir=${profile}`, file, ...flags], {
		env: electronEnv(env),
		timeout,
	});
}
