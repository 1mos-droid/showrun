// For one run on each system: puts the pictures of a test into the log, small.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const ffmpeg = createRequire(import.meta.url)("ffmpeg-static");
for (const folder of process.argv.slice(2).filter((it) => existsSync(it)))
	for (const name of readdirSync(folder).filter((it) => it.endsWith(".png"))) {
		const { stdout } = spawnSync(
			ffmpeg,
			[
				...["-loglevel", "error", "-i", path.join(folder, name)],
				...["-vf", "scale=800:-2", "-q:v", "6", "-f", "mjpeg", "pipe:1"],
			],
			{ maxBuffer: 1e8 },
		);
		for (const line of stdout.toString("base64").match(/.{1,4000}/g) ?? [])
			console.log(`[picture ${name}] ${line}`);
	}
const log = "desktop-control-results/live/showrun.log";
if (existsSync(log)) console.log(readFileSync(log, "utf8").split("\n").slice(-120).join("\n"));
