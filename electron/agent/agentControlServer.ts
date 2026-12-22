import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { ScreenPoint } from "../ipc/cursor/linuxWaylandPointer";
import { globalToImage, HyprlandDesktop, imageToGlobal, type Monitor } from "./hyprlandDesktop";

// A local MCP server that lets an agent see and drive the desktop and record
// what it does. It is off unless SHOWRUN_AGENT_CONTROL is set, listens only on
// loopback, and every request must carry the bearer token from the config file.

export const DEFAULT_AGENT_CONTROL_PORT = 47615;
const MAX_BODY_BYTES = 1024 * 1024;
const RECORDING_START_TIMEOUT_MS = 90_000;
const RECORDING_STOP_TIMEOUT_MS = 30_000;

export type AgentRecordingControl = {
	isRecording(): boolean;
	/** Asks the recorder to start; false when no recorder window can take the request. */
	requestStart(): boolean;
	requestStop(): void;
};

/** The port to serve on, or null when agent control is disabled. */
export function agentControlPort(value: string | undefined): number | null {
	const setting = value?.trim().toLowerCase();
	if (!setting || setting === "0" || setting === "false" || setting === "off") return null;
	if (setting === "1" || setting === "true" || setting === "on")
		return DEFAULT_AGENT_CONTROL_PORT;
	const port = Number(setting);
	if (Number.isInteger(port) && port >= 1024 && port <= 65535) return port;
	throw new Error(`SHOWRUN_AGENT_CONTROL must be 1 or a port from 1024 to 65535, not "${value}"`);
}

export function isAuthorized(header: string | undefined, token: string): boolean {
	const match = header?.match(/^Bearer\s+(\S+)$/i);
	if (!match) return false;
	const given = Buffer.from(match[1]);
	const expected = Buffer.from(token);
	return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Rejects browser-originated and DNS-rebound requests. */
export function isLoopbackRequest(headers: http.IncomingHttpHeaders, port: number): boolean {
	if (headers.origin !== undefined) return false;
	return headers.host === `127.0.0.1:${port}` || headers.host === `localhost:${port}`;
}

/** Reuses the saved token so configured agents keep working across restarts. */
export function loadOrCreateToken(configPath: string, url: string): string {
	try {
		const saved = JSON.parse(fs.readFileSync(configPath, "utf8")) as { token?: unknown };
		if (typeof saved.token === "string" && /^[A-Za-z0-9_-]{32,}$/.test(saved.token)) {
			writeConfig(configPath, url, saved.token);
			return saved.token;
		}
	} catch {
		// Missing or unreadable: issue a new token.
	}
	const token = randomBytes(32).toString("base64url");
	writeConfig(configPath, url, token);
	return token;
}

function writeConfig(configPath: string, url: string, token: string) {
	fs.mkdirSync(path.dirname(configPath), { recursive: true });
	const config = {
		url,
		token,
		claudeCode: `claude mcp add --transport http showrun-agent ${url} --header "Authorization: Bearer ${token}"`,
	};
	fs.writeFileSync(configPath, `${JSON.stringify(config, null, "\t")}\n`, { mode: 0o600 });
	fs.chmodSync(configPath, 0o600);
}

function waitFor(condition: () => boolean, timeoutMs: number): Promise<boolean> {
	return new Promise((resolve) => {
		const deadline = Date.now() + timeoutMs;
		const check = () => {
			if (condition()) return resolve(true);
			if (Date.now() >= deadline) return resolve(false);
			setTimeout(check, 200);
		};
		check();
	});
}

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });
const failure = (error: unknown) => ({
	isError: true,
	content: [
		{ type: "text" as const, text: error instanceof Error ? error.message : String(error) },
	],
});

const point = {
	x: z.number().describe("X in screenshot pixels"),
	y: z.number().describe("Y in screenshot pixels"),
};
const monitorArg = {
	monitor: z
		.string()
		.optional()
		.describe("Monitor name; defaults to the monitor of the latest screenshot"),
};

/** Serializes actions so concurrent requests cannot interleave pointer glides. */
function createActionQueue() {
	let tail: Promise<unknown> = Promise.resolve();
	return <T>(action: () => Promise<T>): Promise<T> => {
		const result = tail.then(action, action);
		tail = result.catch(() => undefined);
		return result;
	};
}

function createMcpServer(
	desktop: HyprlandDesktop,
	recording: AgentRecordingControl,
	state: { monitor?: string },
	enqueue: ReturnType<typeof createActionQueue>,
) {
	const server = new McpServer({ name: "showrun-agent", version: "0.1.0" });
	const monitorFor = (name?: string) => desktop.monitor(name ?? state.monitor);
	const act = (work: () => Promise<string>) =>
		enqueue(work).then(text, failure) as Promise<ReturnType<typeof text>>;
	const target = async (monitorName: string | undefined, at: ScreenPoint) =>
		imageToGlobal(await monitorFor(monitorName), at);

	server.registerTool(
		"screenshot",
		{
			description:
				"Capture a monitor. Every pointer tool takes coordinates in this screenshot's pixels.",
			inputSchema: monitorArg,
		},
		async ({ monitor: name }) => {
			try {
				return await enqueue(async () => {
					const monitor: Monitor = await monitorFor(name);
					state.monitor = monitor.name;
					const [image, cursor] = await Promise.all([
						desktop.screenshot(monitor),
						desktop.cursor(),
					]);
					const width = Math.round(monitor.width * monitor.imageScale);
					const height = Math.round(monitor.height * monitor.imageScale);
					const at = globalToImage(monitor, cursor);
					return {
						content: [
							{
								type: "image" as const,
								data: image.toString("base64"),
								mimeType: "image/png",
							},
							{
								type: "text" as const,
								text: `Monitor ${monitor.name}, ${width}x${height}. Cursor at (${at.x}, ${at.y}).`,
							},
						],
					};
				});
			} catch (error) {
				return failure(error);
			}
		},
	);

	server.registerTool(
		"list_monitors",
		{ description: "List monitors with their screenshot sizes." },
		() =>
			act(async () => {
				const monitors = await desktop.monitors();
				return monitors
					.map(
						(m) =>
							`${m.name}${m.focused ? " (focused)" : ""}: ${Math.round(m.width * m.imageScale)}x${Math.round(m.height * m.imageScale)}`,
					)
					.join("\n");
			}),
	);

	server.registerTool(
		"mouse_move",
		{ description: "Glide the cursor to a point.", inputSchema: { ...point, ...monitorArg } },
		({ x, y, monitor }) =>
			act(async () => {
				await desktop.moveTo(await target(monitor, { x, y }));
				return `Moved to (${x}, ${y})`;
			}),
	);

	server.registerTool(
		"click",
		{
			description: "Click at a point, or where the cursor is when x and y are omitted.",
			inputSchema: {
				x: point.x.optional(),
				y: point.y.optional(),
				button: z.enum(["left", "right", "middle"]).default("left"),
				count: z.number().int().min(1).max(3).default(1).describe("2 for a double click"),
				...monitorArg,
			},
		},
		({ x, y, button, count, monitor }) =>
			act(async () => {
				if ((x === undefined) !== (y === undefined))
					throw new Error("Give both x and y, or neither");
				if (x !== undefined && y !== undefined)
					await desktop.moveTo(await target(monitor, { x, y }));
				await desktop.click(button, count);
				return `${button} click ×${count}`;
			}),
	);

	server.registerTool(
		"drag",
		{
			description: "Press the left button at one point, glide to another and release.",
			inputSchema: {
				from_x: z.number(),
				from_y: z.number(),
				to_x: z.number(),
				to_y: z.number(),
				...monitorArg,
			},
		},
		({ from_x, from_y, to_x, to_y, monitor }) =>
			act(async () => {
				await desktop.drag(
					await target(monitor, { x: from_x, y: from_y }),
					await target(monitor, { x: to_x, y: to_y }),
				);
				return `Dragged (${from_x}, ${from_y}) → (${to_x}, ${to_y})`;
			}),
	);

	server.registerTool(
		"scroll",
		{
			description: "Scroll by wheel notches, optionally after moving to a point.",
			inputSchema: {
				x: point.x.optional(),
				y: point.y.optional(),
				dx: z.number().int().min(-50).max(50).default(0).describe("Positive scrolls right"),
				dy: z.number().int().min(-50).max(50).describe("Positive scrolls down"),
				...monitorArg,
			},
		},
		({ x, y, dx, dy, monitor }) =>
			act(async () => {
				if (x !== undefined && y !== undefined)
					await desktop.moveTo(await target(monitor, { x, y }));
				await desktop.scroll(dx, dy);
				return `Scrolled dx=${dx} dy=${dy}`;
			}),
	);

	server.registerTool(
		"type_text",
		{
			description: "Type text into the focused window.",
			inputSchema: { text: z.string().min(1).max(10_000) },
		},
		({ text: value }) =>
			act(async () => {
				await desktop.typeText(value);
				return `Typed ${value.length} characters`;
			}),
	);

	server.registerTool(
		"press_keys",
		{
			description:
				'Press a key or chord, such as "enter", "ctrl+l", "ctrl+shift+t" or "super+1".',
			inputSchema: { keys: z.string().min(1).max(100) },
		},
		({ keys }) =>
			act(async () => {
				await desktop.pressKeys(keys);
				return `Pressed ${keys}`;
			}),
	);

	server.registerTool(
		"recording_status",
		{ description: "Whether a recording is running." },
		() => Promise.resolve(text(recording.isRecording() ? "recording" : "idle")),
	);

	server.registerTool(
		"start_recording",
		{
			description:
				"Start recording with the recorder's current source and settings. Waits until capture begins. On Wayland the system screen-share picker opens, usually twice (video and cursor tracking): take a screenshot and confirm each one, or the recording fails.",
		},
		async () => {
			if (recording.isRecording()) return text("Already recording");
			if (!recording.requestStart()) return failure("The recorder window is not open");
			const started = await waitFor(
				() => recording.isRecording(),
				RECORDING_START_TIMEOUT_MS,
			);
			return started
				? text("Recording started")
				: failure(
						"Recording did not start. A screen-share picker, error dialog or permission prompt may be waiting: take a screenshot.",
					);
		},
	);

	server.registerTool(
		"stop_recording",
		{ description: "Stop the recording; the editor opens with the result." },
		async () => {
			if (!recording.isRecording()) return text("Not recording");
			recording.requestStop();
			const stopped = await waitFor(
				() => !recording.isRecording(),
				RECORDING_STOP_TIMEOUT_MS,
			);
			return stopped ? text("Recording stopped") : failure("Recording did not stop in time");
		},
	);

	return server;
}

class BodyError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

function readJsonBody(request: http.IncomingMessage): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const declared = Number(request.headers["content-length"]);
		if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
			// Drain without buffering so the client still gets the 413.
			request.resume();
			return reject(new BodyError(413, "Request body too large"));
		}
		let size = 0;
		let tooLarge = false;
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => {
			if (tooLarge) return;
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				// Keep reading and drop the rest: destroying the request here
				// would also destroy the socket before the 413 can be sent.
				tooLarge = true;
				chunks.length = 0;
				return;
			}
			chunks.push(chunk);
		});
		request.on("end", () => {
			if (tooLarge) return reject(new BodyError(413, "Request body too large"));
			try {
				resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
			} catch {
				reject(new BodyError(400, "Request body is not JSON"));
			}
		});
		request.on("error", reject);
	});
}

function reply(response: http.ServerResponse, status: number, message: string) {
	response.writeHead(status, { "Content-Type": "application/json" });
	response.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }));
}

/**
 * Starts agent control when enabled and supported. Returns a stop function,
 * or null when it does not run.
 */
export async function startAgentControlServer(options: {
	env?: NodeJS.ProcessEnv;
	configPath: string;
	recording: AgentRecordingControl;
}): Promise<(() => Promise<void>) | null> {
	const env = options.env ?? process.env;
	// RECORDLY_AGENT_CONTROL still works for setups made before the rename.
	const port = agentControlPort(env.SHOWRUN_AGENT_CONTROL ?? env.RECORDLY_AGENT_CONTROL);
	if (port === null) return null;
	const desktop = HyprlandDesktop.detect(env);
	if (!desktop) {
		console.warn("[agent-control] Only Hyprland sessions are supported for now; not starting.");
		return null;
	}
	const url = `http://127.0.0.1:${port}/mcp`;
	const token = loadOrCreateToken(options.configPath, url);
	const state: { monitor?: string } = {};
	const enqueue = createActionQueue();

	const httpServer = http.createServer(async (request, response) => {
		if (!isLoopbackRequest(request.headers, port)) return reply(response, 403, "Forbidden");
		if (!isAuthorized(request.headers.authorization, token)) {
			return reply(response, 401, "Unauthorized");
		}
		if (request.url !== "/mcp") return reply(response, 404, "Not found");
		if (request.method !== "POST") return reply(response, 405, "Method not allowed");
		let body: unknown;
		try {
			body = await readJsonBody(request);
		} catch (error) {
			const status = error instanceof BodyError ? error.status : 400;
			return reply(response, status, error instanceof Error ? error.message : "Bad request");
		}
		// Stateless: a fresh server and transport per request.
		const server = createMcpServer(desktop, options.recording, state, enqueue);
		const transport = new StreamableHTTPServerTransport({
			sessionIdGenerator: undefined,
			enableJsonResponse: true,
		});
		response.on("close", () => {
			void transport.close();
			void server.close();
		});
		try {
			await server.connect(transport);
			await transport.handleRequest(request, response, body);
		} catch (error) {
			console.error("[agent-control] Request failed:", error);
			if (!response.headersSent) reply(response, 500, "Internal error");
		}
	});

	await new Promise<void>((resolve, reject) => {
		httpServer.once("error", (error: NodeJS.ErrnoException) => {
			reject(
				error.code === "EADDRINUSE"
					? new Error(
							`Port ${port} is already in use. Is another copy running? Set SHOWRUN_AGENT_CONTROL to a free port from 1024 to 65535.`,
						)
					: error,
			);
		});
		httpServer.listen(port, "127.0.0.1", () => {
			httpServer.removeAllListeners("error");
			httpServer.on("error", (error) =>
				console.error("[agent-control] Server error:", error),
			);
			resolve();
		});
	});
	console.log(`[agent-control] Listening on ${url}; connection details in ${options.configPath}`);
	return () =>
		new Promise<void>((resolve) => {
			httpServer.close(() => resolve());
			// Idle keep-alive connections would otherwise hold the port open.
			httpServer.closeAllConnections();
		});
}
