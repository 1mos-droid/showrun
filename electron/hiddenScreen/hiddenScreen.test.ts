import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHiddenScreen } from "./hiddenScreen";
import { belongsThere, describeOpen } from "./tools";
import type { VirtualScreen } from "./virtualScreen";

const nothing = { openTake: () => null, openProject: vi.fn(), editedSteps: () => null };
const closing: (() => unknown)[] = [];
afterEach(async () => {
	for (const close of closing.splice(0)) await close();
});

/** A screen and a second Showrun that only pretend. */
async function setUp({
	idleMs,
	neverReady = false,
}: {
	idleMs?: number;
	neverReady?: boolean;
} = {}) {
	const requests: { url?: string; authorization?: string; body: string }[] = [];
	const server = http.createServer(async (request, response) => {
		let body = "";
		for await (const chunk of request) body += chunk;
		requests.push({
			url: request.url,
			authorization: request.headers.authorization,
			body,
		});
		response.end('{"result":"there"}');
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	closing.push(() => server.close());
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;

	const started: { env: NodeJS.ProcessEnv; process: FakeShowrun; screen: VirtualScreen }[] = [];
	class FakeShowrun extends EventEmitter {
		connected = true;
		answers: unknown[] = [];
		send(message: unknown) {
			this.answers.push(message);
		}
		disconnect = vi.fn(() => {
			this.connected = false;
			this.emit("exit");
		});
	}
	let screen: VirtualScreen;
	const hidden = createHiddenScreen({
		env: { PATH: "/bin", WAYLAND_DISPLAY: "wayland-1" } as unknown as NodeJS.ProcessEnv,
		answers: nothing,
		...(idleMs === undefined ? {} : { idleMs }),
		async startScreen() {
			let end = () => {};
			const ended = new Promise<void>((resolve) => {
				end = resolve;
			});
			screen = {
				env: { DISPLAY: ":7", XAUTHORITY: "/tmp/a word" },
				pid: 77,
				ended,
				stop: vi.fn(async () => end()),
			};
			return screen;
		},
		startShowrun(env) {
			const process = new FakeShowrun();
			started.push({ env, process, screen });
			queueMicrotask(() =>
				neverReady
					? process.emit("exit")
					: process.emit("message", {
							id: 1,
							name: "ready",
							ask: { url, token: "secret" },
						}),
			);
			return process as unknown as ChildProcess;
		},
	});
	return { hidden, started, requests };
}
const { signal } = new AbortController();

describe("the hidden screen", () => {
	it("starts one Showrun there, away from the person's screen", async () => {
		const { hidden, started } = await setUp();
		const [first] = await Promise.all([
			hidden.open({ width: 800, height: 600 }),
			hidden.open(),
		]);
		expect(first).toEqual({
			env: { DISPLAY: ":7", XAUTHORITY: "/tmp/a word" },
			size: { width: 800, height: 600 },
		});
		expect(started).toHaveLength(1);
		expect(started[0].env).toEqual({
			PATH: "/bin",
			DISPLAY: ":7",
			XAUTHORITY: "/tmp/a word",
			SHOWRUN_HIDDEN_SCREEN_SERVER: "77",
		});
	});

	it("passes calls on with the other one's own key", async () => {
		const { hidden, requests } = await setUp();
		await hidden.open();
		expect(await hidden.send("/mcp/lite", '{"id":1}', signal)).toEqual({
			status: 200,
			body: '{"result":"there"}',
		});
		expect(requests).toEqual([
			{ url: "/mcp/lite", authorization: "Bearer secret", body: '{"id":1}' },
		]);
	});

	it("lets Showrun end before its screen, and forgets both", async () => {
		const { hidden, started } = await setUp();
		await hidden.open();
		expect(await hidden.close()).toBe(true);
		const [{ process, screen }] = started;
		expect(process.disconnect.mock.invocationCallOrder[0]).toBeLessThan(
			vi.mocked(screen.stop).mock.invocationCallOrder[0],
		);
		expect(hidden.state()).toBe("closed");
		expect(await hidden.close()).toBe(false);
	});

	it("keeps calls away from the person's screen when it is gone by itself", async () => {
		const { hidden, started } = await setUp();
		await hidden.open();
		started[0].process.emit("exit");
		await vi.waitFor(() => expect(hidden.state()).toBe("lost"));
		expect(belongsThere({ method: "tools/call", params: { name: "click" } }, hidden)).toBe(
			true,
		);
		await expect(hidden.send("/mcp", "{}", signal)).rejects.toThrow();
		// The agent knows about it now.
		expect(await hidden.close()).toBe(true);
		expect(hidden.state()).toBe("closed");
	});

	it("ends when no agent uses it any more", async () => {
		const { hidden } = await setUp({ idleMs: 20 });
		await hidden.open();
		await vi.waitFor(() => expect(hidden.state()).toBe("lost"));
	});

	it("leaves nothing behind when Showrun can't start there", async () => {
		const { hidden, started } = await setUp({ neverReady: true });
		await expect(hidden.open()).rejects.toThrow(
			"Showrun could not start on the hidden screen.",
		);
		expect(started[0].screen.stop).toHaveBeenCalled();
		expect(hidden.state()).toBe("closed");
	});
});

describe("which calls go to the hidden screen", () => {
	const call = (name: string) => ({ method: "tools/call", params: { name } });
	const screen = (state: string) =>
		({ state: () => state }) as Parameters<typeof belongsThere>[1];

	it("takes all tools while it is open, and none without it", () => {
		expect(belongsThere(call("screenshot"), screen("open"))).toBe(true);
		expect(belongsThere(call("screenshot"), screen("closed"))).toBe(false);
		for (const body of [call("close_hidden_screen"), call("open_hidden_screen")])
			expect(belongsThere(body, screen("open"))).toBe(false);
		for (const body of [{ method: "tools/list" }, null, [call("click")]])
			expect(belongsThere(body, screen("open"))).toBe(false);
	});

	it("says how to start an app there", () => {
		const words = describeOpen(
			{ DISPLAY: ":7", XAUTHORITY: "/tmp/a word" },
			{ width: 1600, height: 1000 },
		);
		expect(words).toContain("1600x1000");
		expect(words).toMatch(/^env -u WAYLAND_DISPLAY .* DISPLAY=:7 XAUTHORITY='\/tmp\/a word'$/m);
	});
});
