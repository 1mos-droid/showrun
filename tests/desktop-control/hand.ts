// The hand of a test: moves the pointer and presses keys on the real desktop.
// A program of its own, because agents can't touch the screen while someone is
// live. It answers on this computer only, as Windows gives apps no input.
import { writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { app } from "electron";
import type { AgentDesktop } from "../../electron/agent/electronDesktop";
import { createAgentDesktop } from "../../electron/agent/platformDesktop";
import {
	ensureMacInputBinary,
	ensureNativeWindowListBinary,
} from "../../electron/ipc/paths/binaries";

const { address, root } = JSON.parse(process.env.HAND ?? "{}") as { address: string; root: string };
// The app finds its native helpers next to its own code.
app.getAppPath = () => root;
// It doesn't list its own windows, and Taskbook is an "Electron" too.
app.setName("Hand");
app.on("window-all-closed", () => undefined);

type Wish = { do: keyof AgentDesktop; with: unknown[] };

void app.whenReady().then(async () => {
	app.dock?.hide();
	const desktop = createAgentDesktop();
	if (!desktop) throw new Error("No desktop control fits this session");
	if (process.platform === "darwin")
		await Promise.all([ensureMacInputBinary(), ensureNativeWindowListBinary()]);
	const server = http.createServer((request, response) => {
		let text = "";
		request.on("data", (chunk) => {
			text += chunk;
		});
		request.on("end", async () => {
			try {
				const wish = JSON.parse(text) as Wish;
				const act = desktop[wish.do] as (...args: unknown[]) => Promise<unknown>;
				response.end(JSON.stringify((await act.apply(desktop, wish.with)) ?? null));
			} catch (error) {
				response.statusCode = 500;
				response.end(String((error as Error)?.message ?? error));
			}
		});
	});
	server.listen(0, "127.0.0.1", () =>
		writeFileSync(address, String((server.address() as AddressInfo).port)),
	);
});
