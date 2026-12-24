import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error The agent server package is plain JavaScript.
import { registerDesktop } from "../../services/recordly-mcp/desktop.mjs";
import {
	agentControlPort,
	DEFAULT_AGENT_CONTROL_PORT,
	isAuthorized,
	isLoopbackRequest,
	loadOrCreateToken,
	startAgentControlServer,
} from "./agentControlServer";
import { ElectronDesktop, type InputDriver } from "./electronDesktop";
import { createStepLog } from "./stepLog";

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

const windows = process.platform === "win32";
/** Its picker is a shell script that xdg-desktop-portal-hyprland runs. */
const itHyprlandPicker = it.skipIf(windows);

describe("agent control server", () => {
	let dir: string;
	/** Where the stand-in for Hyprland listens. Windows only allows pipes under its own prefix. */
	let runtimeDir: string;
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
		runtimeDir = windows ? `\\\\.\\pipe\\${path.basename(dir)}` : dir;
		const socketDir = path.join(runtimeDir, "hypr", "test");
		if (!windows) fs.mkdirSync(socketDir, { recursive: true });
		// A stand-in for Hyprland's request socket.
		hyprland = net.createServer((socket) => {
			socket.once("data", (data) => {
				const command = data.toString();
				if (command === "j/monitors") {
					socket.end(
						JSON.stringify([
							{
								id: 0,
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
				} else if (command === "j/clients") {
					socket.end(
						JSON.stringify([
							{
								address: "0x5a1b2c3d",
								class: "firefox",
								title: "ScaleUp POS",
								monitor: 0,
								workspace: { name: "1" },
								focusHistoryID: 0,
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
				XDG_RUNTIME_DIR: runtimeDir,
				XDG_CONFIG_HOME: path.join(dir, "config"),
			},
			recording,
		});
		return JSON.parse(fs.readFileSync(configPath, "utf8")) as { token: string; url: string };
	}

	const call = (token: string, body: unknown, route = "/mcp") =>
		fetch(`http://127.0.0.1:${port}${route}`, {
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
				XDG_RUNTIME_DIR: runtimeDir,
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
		if (!windows)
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

	it("logs a take's steps, one by one and in batches", async () => {
		const steps = createStepLog({
			elapsedMs: () => 1500,
			area: () => ({ x: 0, y: 0, width: 1366, height: 768 }),
		});
		const { token } = await start({
			steps,
			isRecording: () => true,
			requestStart: () => false,
			requestStop: () => {},
		} as Parameters<typeof start>[0]);
		const use = async (name: string, args: unknown) =>
			(
				await (
					await call(token, {
						jsonrpc: "2.0",
						id: 1,
						method: "tools/call",
						params: { name, arguments: args },
					})
				).json()
			).result.content[0].text as string;
		expect(await use("start_step", { title: "Before the take" })).toContain("Not recording");
		await use("mouse_move", { x: 10, y: 10 });
		steps.begin();
		await use("mouse_move", { x: 683, y: 384, note: "Point at the total" });
		await use("run_steps", {
			steps: [
				{ do: "start_step", text: "Check out" },
				{ do: "focus_window", window: "0x5a1b2c3d", note: "Open the till" },
				{ do: "wait", ms: 0 },
				{ do: "click_text" },
			],
		});
		expect(steps.current().steps).toMatchObject([
			{ action: "move", note: "Point at the total", at: { cx: 0.5, cy: 0.5 } },
			{ action: "chapter", note: "Check out", startMs: 1500 },
			{ action: "focus_window", window: { title: "ScaleUp POS", app: "firefox" } },
			// The failed click_text is left out.
			{ action: "wait" },
		]);
		expect(await use("recording_steps", {})).toContain("== Check out");
	});

	it("tells when the edited video shows the steps of a finished recording", async () => {
		let isRecording = true;
		const steps = createStepLog({ elapsedMs: () => 9000, area: () => null });
		steps.begin();
		steps.chapter("Begin", "one");
		steps.end();
		const { token } = await start({
			steps,
			isRecording: () => isRecording,
			requestStart: () => false,
			requestStop: () => {
				isRecording = false;
			},
			editedSteps: async () => ({
				shown: { one: { startMs: 2500, endMs: 2500 } },
				isPreparing: false,
			}),
		} as Parameters<typeof start>[0]);
		const use = async (name: string, path?: string) => {
			const params = { name, arguments: {} };
			const request = { jsonrpc: "2.0", id: 1, method: "tools/call", params };
			const { result } = await (await call(token, request, path)).json();
			return result.content[0].text as string;
		};
		expect(await use("recording_steps")).toContain("  9.00s == Begin");
		expect(await use("stop_recording")).toContain("recording_steps");
		expect(await use("recording_steps")).toContain("  2.50s == Begin");
		// The lite tools don't have it, so they don't talk about it.
		isRecording = true;
		expect(await use("stop_recording", "/mcp/lite")).toBe("Recording stopped");
	});

	it("offers a lite tool set that runs several steps in one call", async () => {
		const { token } = await start();
		const config = JSON.parse(fs.readFileSync(path.join(dir, "agent-control.json"), "utf8"));
		expect(config.liteUrl).toBe(`http://127.0.0.1:${port}/mcp/lite`);
		const list = await (
			await call(token, { jsonrpc: "2.0", id: 1, method: "tools/list" }, "/mcp/lite")
		).json();
		const names = list.result.tools.map((tool: { name: string }) => tool.name).sort();
		expect(names).toEqual([
			"click_text",
			"list_windows",
			"read_screen",
			"recording_status",
			"run_steps",
			"screenshot",
			"start_recording",
			"stop_recording",
		]);
		const ran = await (
			await call(
				token,
				{
					jsonrpc: "2.0",
					id: 2,
					method: "tools/call",
					params: {
						name: "run_steps",
						arguments: {
							steps: [
								{ do: "focus_window", window: "0x5a1b2c3d" },
								{ do: "move", x: 40, y: 50 },
								{ do: "wait", ms: 1 },
								{ do: "drag", x: 1, y: 1 },
								{ do: "wait", ms: 1 },
							],
						},
					},
				},
				"/mcp/lite",
			)
		).json();
		expect(ran.result.isError).toBe(true);
		expect(ran.result.content[0].text).toContain("1. focused 0x5a1b2c3d");
		expect(ran.result.content[0].text).toContain("Stopped at step 4");
		expect(dispatched).toContain('dispatch hl.dsp.focus({window="address:0x5a1b2c3d"})');
		expect(dispatched.at(-1)).toBe("dispatch hl.dsp.cursor.move({x=40, y=50})");
		// The full set still has every tool, the lite ones included.
		const full = await (
			await call(token, { jsonrpc: "2.0", id: 3, method: "tools/list" })
		).json();
		expect(full.result.tools.map((tool: { name: string }) => tool.name)).toEqual(
			expect.arrayContaining(["drag", "press_keys", "run_steps", "read_screen"]),
		);
	});

	it("works from an MCP client the way LM Studio connects, with simple tool schemas", async () => {
		const { token } = await start();
		// LM Studio and similar apps take a URL and an Authorization header.
		const client = new Client({ name: "local-model-app", version: "1.0.0" });
		await client.connect(
			new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp/lite`), {
				requestInit: { headers: { Authorization: `Bearer ${token}` } },
			}),
		);
		try {
			const { tools } = await client.listTools();
			// Small local models stumble on unions and references in schemas.
			const schemas = JSON.stringify(tools.map((tool) => tool.inputSchema));
			expect(schemas).not.toMatch(/"(anyOf|oneOf|allOf|\$ref)"/);
			const prompt = tools.map((tool) => `${tool.name} ${tool.description}`).join(" ");
			// The whole lite tool list stays small enough for a short context.
			expect(prompt.length).toBeLessThan(3000);
			const result = await client.callTool({
				name: "run_steps",
				arguments: { steps: [{ do: "move", x: 5, y: 6 }] },
			});
			expect(result.isError).toBeFalsy();
			expect(dispatched.at(-1)).toBe("dispatch hl.dsp.cursor.move({x=5, y=6})");
		} finally {
			await client.close();
		}
	});

	it("reaches agents connected through Connect agents as desktop_* tools", async () => {
		await start();
		// The editor agent server every connected app already runs.
		const editor = new McpServer({ name: "recordly", version: "0" });
		editor.registerTool("list_projects", { description: "List." }, async () => ({
			content: [],
		}));
		const stopBridge = registerDesktop({
			server: editor,
			canUse: async () => true,
			configPath: path.join(dir, "agent-control.json"),
			pollMs: 50,
		});
		const [a, b] = InMemoryTransport.createLinkedPair();
		await editor.connect(a);
		const agent = new Client({ name: "claude", version: "0" });
		await agent.connect(b);
		try {
			let names: string[] = [];
			for (let i = 0; i < 60 && !names.includes("desktop_run_steps"); i++) {
				await new Promise((resolve) => setTimeout(resolve, 50));
				names = (await agent.listTools()).tools.map((tool) => tool.name);
			}
			expect(names).toEqual(
				expect.arrayContaining([
					"desktop_screenshot",
					"desktop_click",
					"desktop_run_steps",
					"desktop_read_screen",
					"desktop_start_recording",
				]),
			);
			const result = await agent.callTool({
				name: "desktop_run_steps",
				arguments: { steps: [{ do: "move", x: 7, y: 8 }] },
			});
			expect(result.isError).toBeFalsy();
			expect(dispatched.at(-1)).toBe("dispatch hl.dsp.cursor.move({x=7, y=8})");
			// Bad arguments are caught before they reach the desktop.
			const bad = await agent.callTool({
				name: "desktop_run_steps",
				arguments: { steps: [{ do: "launch" }] },
			});
			expect(bad.isError).toBe(true);
		} finally {
			stopBridge();
			await agent.close();
		}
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

	const callTool = async (token: string, name: string, args: Record<string, unknown>) =>
		(
			await (
				await call(token, {
					jsonrpc: "2.0",
					id: 3,
					method: "tools/call",
					params: { name, arguments: args },
				})
			).json()
		).result as { isError?: boolean; content: { text: string }[] };

	const startingRecorder = (onStart: () => void = () => {}) => {
		let recording = false;
		return {
			isRecording: () => recording,
			requestStart: () => {
				onStart();
				setTimeout(() => {
					recording = true;
				}, 50);
				return true;
			},
			requestStop: () => {},
		};
	};

	it("asks the agent to get the user's choice before recording", async () => {
		let starts = 0;
		const { token } = await start(startingRecorder(() => starts++));
		const result = await callTool(token, "start_recording", {});
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain("Ask the user which screen or window to record");
		expect(result.content[0].text).toContain('screen "eDP-1"');
		expect(result.content[0].text).toContain('window "0x5a1b2c3d": ScaleUp POS');
		expect(starts).toBe(0);
	});

	itHyprlandPicker("hands the chosen screen to Hyprland's picker and records", async () => {
		const pending = path.join(dir, "showrun", "agent-share-selection");
		let handedOver = "";
		const { token } = await start(
			startingRecorder(() => {
				handedOver = fs.readFileSync(pending, "utf8");
			}),
		);
		expect((await callTool(token, "set_up_screen_picker", {})).isError).toBeFalsy();
		const script = path.join(dir, "bin", "showrun-share-picker");
		expect(fs.readFileSync(path.join(dir, "config", "hypr", "xdph.conf"), "utf8")).toContain(
			`custom_picker_binary = ${script}`,
		);
		const result = await callTool(token, "start_recording", { screen: "eDP-1" });
		expect(result.content[0].text).toBe("Recording screen eDP-1");
		expect(handedOver).toContain("target=screen:eDP-1");
	});

	itHyprlandPicker("records a chosen window by its Hyprland address", async () => {
		const pending = path.join(dir, "showrun", "agent-share-selection");
		let handedOver = "";
		const { token } = await start(
			startingRecorder(() => {
				handedOver = fs.readFileSync(pending, "utf8");
			}),
		);
		await callTool(token, "set_up_screen_picker", {});
		const missing = await callTool(token, "start_recording", { window: "0xdead" });
		expect(missing.isError).toBe(true);
		const result = await callTool(token, "start_recording", { window: "0x5a1b2c3d" });
		expect(result.isError).toBeFalsy();
		expect(handedOver).toContain(`target=window-address:${0x5a1b2c3d}`);
	});

	itHyprlandPicker("still records, and says so, when the picker is not set up", async () => {
		const { token } = await start(startingRecorder());
		const result = await callTool(token, "start_recording", { screen: "eDP-1" });
		expect(result.isError).toBeFalsy();
		expect(result.content[0].text).toContain("set_up_screen_picker");
		expect(fs.existsSync(path.join(dir, "showrun", "agent-share-selection"))).toBe(false);
	});

	it("rejects a screen that does not exist", async () => {
		const { token } = await start(startingRecorder());
		const result = await callTool(token, "start_recording", { screen: "HDMI-9" });
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain('No monitor named "HDMI-9"');
	});

	describe("on desktops other than Hyprland", () => {
		const moves: string[] = [];
		const input: InputDriver = {
			glide: async (points) => {
				moves.push(`glide ${points.at(-1)?.x},${points.at(-1)?.y}`);
			},
			button: async (button, action, count) => {
				moves.push(`${button} ${action} ${count ?? 1}`);
			},
			scroll: async () => {},
			type: async (text) => {
				moves.push(`type ${text}`);
			},
			keys: async () => {},
			focus: async () => {},
		};
		const otherDesktop = () =>
			new ElectronDesktop({
				name: "Windows",
				displays: {
					getAllDisplays: () => [
						{
							id: 7,
							label: "Built-in",
							bounds: { x: 0, y: 0, width: 1280, height: 800 },
							scaleFactor: 1,
						},
					],
					getCursorScreenPoint: () => ({ x: 0, y: 0 }),
					getDisplayNearestPoint: () => ({ id: 7 }),
				},
				captureScreens: async () => [],
				listWindows: async () => [
					{ id: "window:4242:0", name: "Notes", appName: "Notepad" },
				],
				input,
			});

		async function startOther(
			recording: Parameters<typeof startAgentControlServer>[0]["recording"],
		) {
			const configPath = path.join(dir, "agent-control.json");
			stop = await startAgentControlServer({
				configPath,
				env: { SHOWRUN_AGENT_CONTROL: String(port) },
				recording,
				createDesktop: otherDesktop,
			});
			return JSON.parse(fs.readFileSync(configPath, "utf8")) as { token: string };
		}

		it("selects the chosen screen or window itself and records, with no picker", async () => {
			const chosen: unknown[] = [];
			const { token } = await startOther({
				...startingRecorder(),
				selectSource: async (target) => {
					chosen.push(target);
					return true;
				},
			});
			const tools = (
				await (await call(token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).json()
			).result.tools.map((tool: { name: string }) => tool.name);
			expect(tools).toContain("start_recording");
			expect(tools).not.toContain("set_up_screen_picker");

			const choices = await callTool(token, "start_recording", {});
			expect(choices.content[0].text).toContain('screen "Built-in"');
			expect(choices.content[0].text).toContain('window "window:4242:0": Notes [Notepad]');

			expect(
				(await callTool(token, "start_recording", { screen: "Built-in" })).content[0].text,
			).toBe("Recording screen Built-in");
			expect(chosen).toEqual([{ kind: "screen", displayId: 7 }]);
		});

		it("starts one recording at a time", async () => {
			const { token } = await startOther({
				...startingRecorder(),
				selectSource: async () => true,
			});
			const [first, second] = await Promise.all([
				callTool(token, "start_recording", { screen: "Built-in" }),
				new Promise((resolve) => setTimeout(resolve, 10)).then(() =>
					callTool(token, "start_recording", { screen: "Built-in" }),
				),
			]);
			expect(first.content[0].text).toBe("Recording screen Built-in");
			expect(second.isError).toBe(true);
			expect(second.content[0].text).toContain("already starting");
		});

		it("records a window by its source id", async () => {
			const chosen: unknown[] = [];
			const { token } = await startOther({
				...startingRecorder(),
				selectSource: async (target) => {
					chosen.push(target);
					return true;
				},
			});
			const result = await callTool(token, "start_recording", { window: "window:4242:0" });
			expect(result.isError).toBeFalsy();
			expect(chosen).toEqual([{ kind: "window", address: "window:4242:0" }]);
		});

		it("says so when the source could not be selected", async () => {
			let starts = 0;
			const { token } = await startOther({
				...startingRecorder(() => starts++),
				selectSource: async () => false,
			});
			const result = await callTool(token, "start_recording", { screen: "Built-in" });
			expect(result.isError).toBe(true);
			expect(starts).toBe(0);
		});

		it("leaves the choice to the system's dialog where the system chooses", async () => {
			const configPath = path.join(dir, "agent-control.json");
			let starts = 0;
			stop = await startAgentControlServer({
				configPath,
				env: { SHOWRUN_AGENT_CONTROL: String(port) },
				recording: { ...startingRecorder(() => starts++), selectSource: async () => false },
				createDesktop: () =>
					new Proxy(otherDesktop(), {
						get: (target, key) =>
							key === "sourcePicker" ? "system" : Reflect.get(target, key, target),
					}),
			});
			const { token } = JSON.parse(fs.readFileSync(configPath, "utf8"));
			const choices = await callTool(token, "start_recording", {});
			expect(choices.content[0].text).toContain("the system's own dialog asks the user");
			const result = await callTool(token, "start_recording", { screen: "Built-in" });
			expect(result.isError).toBeFalsy();
			expect(result.content[0].text).toContain(
				"check with them that screen Built-in was picked",
			);
			expect(starts).toBe(1);
		});

		it("moves, clicks and types through the desktop's own input", async () => {
			moves.length = 0;
			const { token } = await startOther(startingRecorder());
			expect((await callTool(token, "click", { x: 100, y: 50 })).isError).toBeFalsy();
			expect((await callTool(token, "type_text", { text: "hello" })).isError).toBeFalsy();
			expect(moves[0]).toMatch(/^glide /);
			expect(moves).toContain("left click 1");
			expect(moves).toContain("type hello");
		});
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
