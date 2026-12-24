import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { startAgentControlServer } from "../agent/agentControlServer";
import type { AgentDesktop } from "../agent/electronDesktop";
import type { AgentRecordingControl } from "../agent/recordingControl";
import type { ShootService } from "../agent/shootTools";
import { currentProjectPath, currentVideoPath, setCurrentProjectPath } from "../ipc/state";
import { recordingEditorLoading } from "../recordingEditorLoading";
import { SERVER_VARIABLE } from "./hiddenScreen";
import { askThrough } from "./link";
import { SCREEN_FOLDER } from "./virtualScreen";

// The Showrun on the hidden screen. It shows no window, offers its tools to the
// one that started it, and gives that one everything it records.

export type ServeParts = {
	recording: AgentRecordingControl;
	shoot: ShootService;
	createDesktop(): AgentDesktop | null;
};

const freePort = () =>
	new Promise<number>((resolve, reject) => {
		const server = net.createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address() as net.AddressInfo;
			server.close(() => resolve(port));
		});
	});

/**
 * The screen ends with the Showrun that opened it, also when that one crashed.
 * This program loses its own windows with it, so it is the last thing to do.
 */
async function endScreen(folder: string) {
	await fs.rm(folder, { recursive: true, force: true });
	const server = Number(process.env[SERVER_VARIABLE]);
	try {
		if (server > 1) process.kill(server);
	} catch {
		// It has ended already.
	}
}

let ask: ReturnType<typeof askThrough> | null = null;

/** Until the Showrun that started this one is gone. */
export async function serveHiddenScreen({ recording, shoot, createDesktop }: ServeParts) {
	// Only what opened the screen made this folder, and it goes with the screen.
	const folder = path.dirname(process.env.XAUTHORITY ?? "");
	if (!process.send || !path.basename(folder).startsWith(SCREEN_FOLDER))
		throw new Error("Showrun opens its hidden screen by itself.");
	const parent = askThrough(process as Parameters<typeof askThrough>[0]);
	ask = parent;
	const isGone = new Promise<void>((resolve) => process.once("disconnect", () => resolve()));
	const configPath = path.join(folder, "agent-control.json");
	try {
		const stop = await startAgentControlServer({
			configPath,
			port: await freePort(),
			createDesktop,
			recording: {
				...recording,
				requestStart: (options) =>
					recording.requestStart({ ...options, onHiddenScreen: true }),
				editedSteps: () => parent("editedSteps", null),
			},
			shoot: { ...shoot, openProject: () => parent("openProject", null) },
		});
		if (!stop) throw new Error("This screen can't be controlled.");
		const { url, token } = JSON.parse(await fs.readFile(configPath, "utf8"));
		await parent("ready", { url, token });
		await isGone;
		await stop();
	} finally {
		await endScreen(folder);
	}
}

/** Takes the place of the editor, which would open where nobody sees it. */
export async function handOverTake() {
	const { error } = await recordingEditorLoading.wait();
	const take = {
		videoPath: currentVideoPath,
		projectPath: currentProjectPath,
		...(error ? { problem: error } : {}),
	};
	setCurrentProjectPath(null);
	await ask?.("openTake", take);
}
