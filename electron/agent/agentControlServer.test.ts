import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	agentControlPort,
	DEFAULT_AGENT_CONTROL_PORT,
	isAuthorized,
	isLoopbackRequest,
	loadOrCreateToken,
	startAgentControlServer,
} from "./agentControlServer";

describe("agentControlPort", () => {
	it("is off unless enabled", () => {
		for (const value of [undefined, "", "0", "false", "off"])
			expect(agentControlPort(value)).toBeNull();
		expect(agentControlPort("1")).toBe(DEFAULT_AGENT_CONTROL_PORT);
		expect(agentControlPort("48000")).toBe(48000);
		expect(() => agentControlPort("80")).toThrow();
		expect(() => agentControlPort("yes please")).toThrow();
	});
});

describe("request checks", () => {
	it("requires the exact bearer token", () => {
		expect(isAuthorized("Bearer secret-token", "secret-token")).toBe(true);
		expect(isAuthorized("Bearer secret-tokem", "secret-token")).toBe(false);
		expect(isAuthorized("Bearer secret", "secret-token")).toBe(false);
		expect(isAuthorized("secret-token", "secret-token")).toBe(false);
		expect(isAuthorized(undefined, "secret-token")).toBe(false);
	});

	it("accepts only loopback hosts without a browser origin", () => {
		expect(isLoopbackRequest({ host: "127.0.0.1:47615" }, 47615)).toBe(true);
		expect(isLoopbackRequest({ host: "localhost:47615" }, 47615)).toBe(true);
		expect(isLoopbackRequest({ host: "evil.example:47615" }, 47615)).toBe(false);
		expect(
			isLoopbackRequest({ host: "127.0.0.1:47615", origin: "https://evil.example" }, 47615),
		).toBe(false);
	});
});

describe("agent control server", () => {
	let dir: string;
	let hyprland: net.Server;
	let dispatched: string[];
	let luaConfig: boolean;
	let stop: (() => Promise<void>) | null = null;
	// A new port per test, so pooled client connections never reach a closed server.
	let port = 47000 + Math.floor(Math.random() * 900);

	beforeEach(async () => {
		port += 1;
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-control-"));
		dispatched = [];
		luaConfig = true;
		const socketDir = path.join(dir, "hypr", "test");
		fs.mkdirSync(socketDir, { recursive: true });
		// A stand-in for Hyprland's request socket.
		hyprland = net.createServer((socket) => {
			socket.once("data", (data) => {
				const command = data.toString();
				if (command === "j/monitors") {
					socket.end(
						JSON.stringify([
							{
								name: "eDP-1",
								focused: true,
								x: 0,
								y: 0,
								width: 1366,
								height: 768,
								scale: 1,
							},
						]),
					);
				} else if (command === "j/cursorpos") {
					socket.end(JSON.stringify({ x: 10, y: 10 }));
				} else if (command.startsWith("dispatch hl.") !== luaConfig) {
					socket.end("error: unknown dispatcher");
				} else {
					dispatched.push(command);
					socket.end("ok");
				}
			});
		});
		await new Promise<void>((resolve) =>
			hyprland.listen(path.join(socketDir, ".socket.sock"), resolve),
		);
	});

	afterEach(async () => {
		await stop?.();
		stop = null;
		await new Promise((resolve) => hyprland.close(resolve));
		fs.rmSync(dir, { recursive: true, force: true });
	});

	async function start(
		recording = { isRecording: () => false, requestStart: () => false, requestStop: () => {} },
	) {
		const configPath = path.join(dir, "agent-control.json");
		stop = await startAgentControlServer({
			configPath,
			env: {
				SHOWRUN_AGENT_CONTROL: String(port),
				HYPRLAND_INSTANCE_SIGNATURE: "test",
				XDG_RUNTIME_DIR: dir,
			},
			recording,
		});
		return JSON.parse(fs.readFileSync(configPath, "utf8")) as { token: string; url: string };
	}

	const call = (token: string, body: unknown) =>
		fetch(`http://127.0.0.1:${port}/mcp`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
			},
			body: JSON.stringify(body),
		});

	it("does not start when disabled", async () => {
		expect(
			await startAgentControlServer({
				configPath: path.join(dir, "agent-control.json"),
				env: {},
				recording: {
					isRecording: () => false,
					requestStart: () => false,
					requestStop: () => {},
				},
			}),
		).toBeNull();
	});

	it("still reads the pre-rename RECORDLY_AGENT_CONTROL setting", async () => {
		stop = await startAgentControlServer({
			configPath: path.join(dir, "agent-control.json"),
			env: {
				RECORDLY_AGENT_CONTROL: String(port),
				HYPRLAND_INSTANCE_SIGNATURE: "test",
				XDG_RUNTIME_DIR: dir,
			},
			recording: {
				isRecording: () => false,
				requestStart: () => false,
				requestStop: () => {},
			},
		});
		expect(stop).not.toBeNull();
	});

	it("rejects requests without the token", async () => {
		await start();
		const response = await call("wrong", { jsonrpc: "2.0", id: 1, method: "tools/list" });
		expect(response.status).toBe(401);
	});

	it("lists tools and glides the cursor in layout coordinates", async () => {
		const { token } = await start();
		expect(fs.statSync(path.join(dir, "agent-control.json")).mode & 0o777).toBe(0o600);
		const list = await (
			await call(token, { jsonrpc: "2.0", id: 1, method: "tools/list" })
		).json();
		expect(list.result.tools.map((tool: { name: string }) => tool.name)).toEqual(
			expect.arrayContaining([
				"screenshot",
				"click",
				"type_text",
				"press_keys",
				"start_recording",
			]),
		);
		const moved = await (
			await call(token, {
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name: "mouse_move", arguments: { x: 300, y: 200 } },
			})
		).json();
		expect(moved.result.isError).toBeFalsy();
		expect(dispatched.at(-1)).toBe("dispatch hl.dsp.cursor.move({x=300, y=200})");
		expect(dispatched.length).toBeGreaterThan(1);
	});

	it("falls back to the legacy dispatcher for hyprlang configs", async () => {
		luaConfig = false;
		const { token } = await start();
		const moved = await (
			await call(token, {
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name: "mouse_move", arguments: { x: 40, y: 50 } },
			})
		).json();
		expect(moved.result.isError).toBeFalsy();
		expect(dispatched.at(-1)).toBe("dispatch movecursor 40 50");
	});

	it("starts recording through the recorder and waits for capture", async () => {
		let recording = false;
		const { token } = await start({
			isRecording: () => recording,
			requestStart: () => {
				setTimeout(() => {
					recording = true;
				}, 50);
				return true;
			},
			requestStop: () => {},
		});
		const started = await (
			await call(token, {
				jsonrpc: "2.0",
				id: 3,
				method: "tools/call",
				params: { name: "start_recording", arguments: {} },
			})
		).json();
		expect(started.result.content[0].text).toBe("Recording started");
	});

	it("answers an oversized body with 413 instead of dropping the connection", async () => {
		const { token } = await start();
		const response = await call(token, {
			jsonrpc: "2.0",
			id: 4,
			method: "tools/call",
			params: { name: "type_text", arguments: { text: "a".repeat(2 * 1024 * 1024) } },
		});
		expect(response.status).toBe(413);
		expect((await response.json()).error.message).toBe("Request body too large");
	});

	it("explains a port that is already taken", async () => {
		const blocker = net.createServer();
		await new Promise<void>((resolve) => blocker.listen(port, "127.0.0.1", resolve));
		try {
			await expect(start()).rejects.toThrow(`Port ${port} is already in use`);
		} finally {
			await new Promise((resolve) => blocker.close(resolve));
		}
	});
});

describe("loadOrCreateToken", () => {
	it("keeps an existing token", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-token-"));
		const file = path.join(dir, "agent-control.json");
		const first = loadOrCreateToken(file, "http://127.0.0.1:1/mcp");
		expect(loadOrCreateToken(file, "http://127.0.0.1:1/mcp")).toBe(first);
		fs.rmSync(dir, { recursive: true, force: true });
	});
});
