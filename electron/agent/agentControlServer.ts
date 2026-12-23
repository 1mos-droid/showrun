import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { AgentStepAction, AgentStepsTarget } from "../../src/shared/agentSteps";
import type { ScreenPoint } from "../ipc/cursor/linuxWaylandPointer";
import type { AgentDesktop } from "./electronDesktop";
import { globalToImage, HyprlandDesktop, imageToGlobal, type Monitor } from "./hyprlandDesktop";
import {
	noteArg,
	registerLiteTools,
	SCREENSHOT_EDGES,
	type ScreenshotSize,
	secretArg,
	withScreenshotEdge,
} from "./liteTools";
import {
	clearPendingSelection,
	configurePicker,
	installPickerScript,
	isPickerConfigured,
	PORTAL_RESTART_COMMAND,
	type ShareTarget,
	writePendingSelection,
} from "./sharePicker";
import { createStepLog, describeSteps, type StepDraft, type StepRecorder } from "./stepLog";

// A local MCP server that lets an agent see and drive the desktop and record
// what it does. It is off unless SHOWRUN_AGENT_CONTROL is set, listens only on
// loopback, and every request must carry the bearer token from the config file.

export const DEFAULT_AGENT_CONTROL_PORT = 47615;
const MAX_BODY_BYTES = 1024 * 1024;
const RECORDING_START_TIMEOUT_MS = 90_000;
/** The person answers the system's sharing dialog, which can take a while. */
const SYSTEM_PICKER_TIMEOUT_MS = 180_000;
const RECORDING_STOP_TIMEOUT_MS = 30_000;
/** How long an agent's screen choice stays after capture starts. */
const SELECTION_GRACE_MS = 15_000;

export type AgentRecordingControl = {
	isRecording(): boolean;
	/** Logs what the agent does during a take; nothing is logged without it. */
	steps?: StepRecorder;
	/**
	 * Chooses what the next recording captures, on desktops where Showrun picks
	 * the source itself (not Hyprland, whose screen-share picker chooses).
	 */
	selectSource?(
		target: { kind: "screen"; displayId: number } | { kind: "window"; address: string },
	): Promise<boolean>;
	/**
	 * Asks the recorder to start, opening the recording bar first when it is
	 * closed; false when no recorder can take the request.
	 */
	requestStart(): boolean;
	/** Withdraws a start request that did not lead to a recording. */
	cancelStart?(): void;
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
		// Fewer, cheaper tools for free plans and local models.
		liteUrl: `${url}/lite`,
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

type PickerContext = { scriptPath: string | null; env: NodeJS.ProcessEnv };

type ControlState = {
	monitor?: string;
	screenshotEdge?: number;
	/** A start_recording call is waiting for capture to begin. */
	startingRecording?: boolean;
};

/**
 * The tools a lite connection offers: fewer, cheaper ones for free plans and
 * local models, whose context and request budgets are small.
 */
export const LITE_TOOLS = new Set([
	"screenshot",
	"read_screen",
	"click_text",
	"run_steps",
	"list_windows",
	"recording_status",
	"start_recording",
	"stop_recording",
]);

/** The URL path for each tool set. */
export const AGENT_CONTROL_PATHS = { full: "/mcp", lite: "/mcp/lite" } as const;

const runFile = promisify(execFile);

function createMcpServer(
	desktop: AgentDesktop,
	recording: AgentRecordingControl,
	state: ControlState,
	enqueue: ReturnType<typeof createActionQueue>,
	picker: PickerContext,
	options: { lite?: boolean } = {},
) {
	const server = new McpServer({ name: "showrun-agent", version: "0.1.0" });
	// Every tool goes through this, so a lite connection can drop the rest.
	const registered = new Map<string, { remove(): void }>();
	const registerTool = server.registerTool.bind(server) as (
		name: string,
		...rest: unknown[]
	) => { remove(): void };
	server.registerTool = ((name: string, ...rest: unknown[]) => {
		const handle = registerTool(name, ...rest);
		registered.set(name, handle);
		return handle;
	}) as typeof server.registerTool;
	// Pointer coordinates are in the pixels of the latest screenshot's size.
	const monitorFor = async (name?: string) =>
		withScreenshotEdge(await desktop.monitor(name ?? state.monitor), state.screenshotEdge);
	const steps = recording.steps ?? createStepLog({ elapsedMs: () => 0, area: () => null });
	const act = (work: () => Promise<string>) =>
		enqueue(work).then(text, failure) as Promise<ReturnType<typeof text>>;
	/** An action that belongs in the take's step log. */
	const step = (
		action: AgentStepAction,
		note: string | undefined,
		work: (draft: StepDraft) => Promise<string>,
	) => act(() => steps.record(action, note, work));
	const target = async (monitorName: string | undefined, at: ScreenPoint) =>
		imageToGlobal(await monitorFor(monitorName), at);

	server.registerTool(
		"screenshot",
		{
			description:
				"Capture a monitor. Every pointer tool takes coordinates in the pixels of the latest screenshot. small and medium are compact JPEGs that cost far less on free plans and local models; large is full detail.",
			inputSchema: {
				...monitorArg,
				size: z
					.enum(["small", "medium", "large"])
					.optional()
					.describe("Image size; defaults to the previous one"),
			},
		},
		async ({ monitor: name, size }) => {
			try {
				return await enqueue(async () => {
					const chosen: ScreenshotSize | undefined =
						size ?? (options.lite && !state.screenshotEdge ? "medium" : undefined);
					if (chosen) state.screenshotEdge = SCREENSHOT_EDGES[chosen];
					const monitor: Monitor = await monitorFor(name);
					state.monitor = monitor.name;
					const compact =
						state.screenshotEdge !== undefined &&
						state.screenshotEdge < SCREENSHOT_EDGES.large;
					const [image, cursor] = await Promise.all([
						desktop.screenshot(monitor, { format: compact ? "jpeg" : "png" }),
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
								mimeType: compact ? "image/jpeg" : "image/png",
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
		{
			description: "Glide the cursor to a point.",
			inputSchema: { ...point, ...monitorArg, ...noteArg },
		},
		({ x, y, monitor, note }) =>
			step("move", note, async (draft) => {
				draft.at = await target(monitor, { x, y });
				await desktop.moveTo(draft.at);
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
				...noteArg,
			},
		},
		({ x, y, button, count, monitor, note }) =>
			step("click", note, async (draft) => {
				if ((x === undefined) !== (y === undefined))
					throw new Error("Give both x and y, or neither");
				Object.assign(draft, { button, count });
				if (x !== undefined && y !== undefined) {
					draft.at = await target(monitor, { x, y });
					await desktop.moveTo(draft.at);
				} else if (steps.isLogging()) draft.at = await desktop.cursor();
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
				...noteArg,
			},
		},
		({ from_x, from_y, to_x, to_y, monitor, note }) =>
			step("drag", note, async (draft) => {
				draft.at = await target(monitor, { x: from_x, y: from_y });
				draft.to = await target(monitor, { x: to_x, y: to_y });
				await desktop.drag(draft.at, draft.to);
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
				...noteArg,
			},
		},
		({ x, y, dx, dy, monitor, note }) =>
			step("scroll", note, async (draft) => {
				Object.assign(draft, { dx, dy });
				if (x !== undefined && y !== undefined) {
					draft.at = await target(monitor, { x, y });
					await desktop.moveTo(draft.at);
				}
				await desktop.scroll(dx, dy);
				return `Scrolled dx=${dx} dy=${dy}`;
			}),
	);

	server.registerTool(
		"type_text",
		{
			description: "Type text into the focused window.",
			inputSchema: { text: z.string().min(1).max(10_000), secret: secretArg, ...noteArg },
		},
		({ text: value, secret, note }) =>
			step("type", note, async (draft) => {
				Object.assign(draft, { text: value, secret });
				await desktop.typeText(value);
				return `Typed ${value.length} characters`;
			}),
	);

	server.registerTool(
		"press_keys",
		{
			description:
				'Press a key or chord, such as "enter", "ctrl+l", "ctrl+shift+t" or "super+1".',
			inputSchema: { keys: z.string().min(1).max(100), ...noteArg },
		},
		({ keys, note }) =>
			step("keys", note, async (draft) => {
				draft.keys = keys;
				await desktop.pressKeys(keys);
				return `Pressed ${keys}`;
			}),
	);

	server.registerTool(
		"start_step",
		{
			description:
				'While recording, start a named part of the demo, such as "Create a project". Titles become the video\'s chapters.',
			inputSchema: { title: z.string().trim().min(1).max(120) },
		},
		({ title }) =>
			act(async () =>
				steps.chapter(title)
					? `Started "${title}"`
					: "Not recording, so nothing was marked",
			),
	);

	server.registerTool(
		"recording_steps",
		{
			description:
				"What you did in the current or latest recording, with times, to check a demo or do it again. Text typed as secret is not included.",
		},
		() => Promise.resolve(text(describeSteps(steps.current()))),
	);

	server.registerTool(
		"recording_status",
		{ description: "Whether a recording is running." },
		() => Promise.resolve(text(recording.isRecording() ? "recording" : "idle")),
	);

	server.registerTool(
		"list_windows",
		{ description: "List open windows that can be recorded, with their addresses." },
		() =>
			act(async () => {
				const windows = await desktop.windows();
				if (windows.length === 0)
					return desktop.sourcePicker === "system"
						? `${desktop.name} does not let apps list windows. To record one, call start_recording with any screen and ask the user to pick the window in the system's dialog.`
						: "No windows are open.";
				return windows
					.map(
						(w) =>
							`${w.address}: ${w.title || "(untitled)"}${w.appClass ? ` [${w.appClass}]` : ""}${w.monitor ? ` on ${w.monitor}` : ""}${w.workspace ? `, workspace ${w.workspace}` : ""}${w.focused ? " (focused)" : ""}`,
					)
					.join("\n");
			}),
	);

	const choicesText = async () => {
		const [monitors, windows] = await Promise.all([desktop.monitors(), desktop.windows()]);
		const screens = monitors.map((m) => `- screen "${m.name}"${m.focused ? " (focused)" : ""}`);
		const apps = windows
			.slice(0, 20)
			.map(
				(w) =>
					`- window "${w.address}": ${w.title || "(untitled)"}${w.appClass ? ` [${w.appClass}]` : ""}`,
			);
		const note =
			desktop.sourcePicker === "system"
				? [
						`On ${desktop.name} the system's own dialog asks the user what to record, a screen or a window. Pass any screen; the user picks in the dialog.`,
					]
				: [];
		return [...screens, ...apps, ...note].join("\n");
	};

	server.registerTool(
		"start_recording",
		{
			description:
				"Record a screen or a window. First ask the user which screen or window to record, offering the choices from list_monitors and list_windows, then pass their answer as screen or window. Showrun selects it and starts recording, so nobody has to click the system screen-share picker. Waits until capture begins.",
			inputSchema: {
				screen: z
					.string()
					.optional()
					.describe('Monitor name from list_monitors, such as "eDP-1" or "Built-in"'),
				window: z
					.string()
					.optional()
					.describe(
						'Window address from list_windows, such as "0x55d1c0e4a2b0" or "window:4242:0"',
					),
			},
		},
		async ({ screen, window }) => {
			// Two starts at once would race for the same picker choice and recorder.
			if (state.startingRecording)
				return failure(
					"Another recording is already starting. Wait for it, then call recording_status.",
				);
			state.startingRecording = true;
			try {
				if (recording.isRecording()) return text("Already recording");
				if (screen && window) return failure("Give either screen or window, not both");
				if (!screen && !window) {
					return failure(
						`Ask the user which screen or window to record, then call start_recording again with their choice.\n${await choicesText()}`,
					);
				}
				let shareTarget: ShareTarget;
				let monitorId: number | undefined;
				let stepsTarget: AgentStepsTarget;
				if (screen) {
					monitorId = (await desktop.monitor(screen)).id;
					shareTarget = { kind: "screen", monitor: screen };
					stepsTarget = { kind: "screen", name: screen };
				} else {
					const windows = await desktop.windows();
					const match = windows.find(
						(w) => w.address.toLowerCase() === String(window).toLowerCase(),
					);
					if (!match) {
						return failure(
							`No open window has address ${window}. Choices:\n${await choicesText()}`,
						);
					}
					shareTarget = { kind: "window", address: match.address };
					stepsTarget = {
						kind: "window",
						title: match.title,
						...(match.appClass ? { app: match.appClass } : {}),
					};
				}
				steps.setTarget(stepsTarget);
				if (desktop.sourcePicker === "system") {
					// The system's own dialog asks the person what to share.
					if (!recording.requestStart())
						return failure("The recorder window is not open");
					const started = await waitFor(
						() => recording.isRecording(),
						SYSTEM_PICKER_TIMEOUT_MS,
					);
					if (!started) recording.cancelStart?.();
					return started
						? text(
								`Recording started. On ${desktop.name} the system asks the user what to share, so check with them that ${screen ? `screen ${screen}` : "the right window"} was picked.`,
							)
						: failure(
								"Recording did not start. The system's screen-sharing dialog may be waiting for the user: ask them to pick what to record there.",
							);
				}
				if (!(desktop instanceof HyprlandDesktop)) {
					// Showrun picks the source itself here; no system picker is involved.
					const chosen =
						shareTarget.kind === "screen"
							? monitorId !== undefined &&
								(await recording.selectSource?.({
									kind: "screen",
									displayId: monitorId,
								}))
							: await recording.selectSource?.({
									kind: "window",
									address: shareTarget.address,
								});
					if (!chosen)
						return failure("Showrun could not select that screen or window to record");
					if (!recording.requestStart())
						return failure("The recorder window is not open");
					const started = await waitFor(
						() => recording.isRecording(),
						RECORDING_START_TIMEOUT_MS,
					);
					if (!started) recording.cancelStart?.();
					return started
						? text(`Recording ${screen ? `screen ${screen}` : `window ${window}`}`)
						: failure(
								"Recording did not start. A permission prompt or error may be waiting: take a screenshot.",
							);
				}
				const automatic =
					picker.scriptPath !== null && isPickerConfigured(picker.scriptPath, picker.env);
				const selection = automatic
					? writePendingSelection(shareTarget, picker.env)
					: undefined;
				if (!recording.requestStart()) {
					if (selection) clearPendingSelection(picker.env, selection);
					return failure("The recorder window is not open");
				}
				const started = await waitFor(
					() => recording.isRecording(),
					RECORDING_START_TIMEOUT_MS,
				);
				const label = screen ? `screen ${screen}` : `window ${window}`;
				if (selection) {
					// The cursor-tracking session can ask the portal just after capture
					// starts, so keep the choice briefly before withdrawing it. Only this
					// choice goes, never one a later recording made.
					const withdraw = setTimeout(
						() => clearPendingSelection(picker.env, selection),
						started ? SELECTION_GRACE_MS : 0,
					);
					withdraw.unref?.();
				}
				if (!started) {
					recording.cancelStart?.();
					return failure(
						automatic
							? "Recording did not start. An error dialog or permission prompt may be waiting: take a screenshot."
							: "Recording did not start. Hyprland's screen-share picker is waiting for a choice: take a screenshot and pick the same screen or window, or call set_up_screen_picker so Showrun answers it next time.",
					);
				}
				return text(
					automatic
						? `Recording ${label}`
						: `Recording started. Showrun could not choose ${label} for you because Hyprland's picker is not set up for it, so check that the right one was picked. Call set_up_screen_picker, with the user's agreement, to skip the picker next time.`,
				);
			} catch (error) {
				return failure(error);
			} finally {
				state.startingRecording = false;
				// A take started by hand later on records something else.
				if (!recording.isRecording()) steps.setTarget(undefined);
			}
		},
	);

	server.registerTool(
		"set_up_screen_picker",
		{
			description:
				"Lets Showrun answer Hyprland's screen-share picker when an agent starts a recording. It adds one line to ~/.config/hypr/xdph.conf (keeping a backup) and, with restart_portal, restarts the screen-share portal, which stops any screen share in progress. Other apps still get the normal picker. Ask the user before calling this.",
			inputSchema: {
				restart_portal: z
					.boolean()
					.default(false)
					.describe("Restart xdg-desktop-portal-hyprland so the change applies now"),
			},
		},
		({ restart_portal }) =>
			act(async () => {
				if (!picker.scriptPath) throw new Error("Showrun could not install its picker.");
				const result = configurePicker(picker.scriptPath, picker.env);
				const lines = [
					result.changed
						? `Added custom_picker_binary to ${result.configPath}${result.backupPath ? ` (old copy at ${result.backupPath})` : ""}.`
						: `${result.configPath} already uses Showrun's picker.`,
				];
				if (restart_portal) {
					await runFile(
						"systemctl",
						["--user", "restart", "xdg-desktop-portal-hyprland"],
						{
							timeout: 15_000,
						},
					);
					lines.push("Restarted the screen-share portal.");
				} else if (result.changed) {
					lines.push(`It applies after: ${PORTAL_RESTART_COMMAND}`);
				}
				return lines.join(" ");
			}),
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

	registerLiteTools(server, {
		desktop,
		monitorFor,
		rememberMonitor: (monitor) => {
			state.monitor = monitor.name;
		},
		enqueue,
		steps,
	});

	if (options.lite) {
		for (const [name, handle] of registered) {
			if (LITE_TOOLS.has(name)) continue;
			handle.remove();
			registered.delete(name);
		}
	}
	// Only Hyprland has a screen-share picker to set up.
	if (!(desktop instanceof HyprlandDesktop)) registered.get("set_up_screen_picker")?.remove();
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
	/** Serve on this port; without it, the start-up variable decides. */
	port?: number;
	/** The desktop to control; Hyprland's when not given. */
	createDesktop?: () => AgentDesktop | null;
}): Promise<(() => Promise<void>) | null> {
	const env = options.env ?? process.env;
	// RECORDLY_AGENT_CONTROL still works for setups made before the rename.
	const port =
		options.port ?? agentControlPort(env.SHOWRUN_AGENT_CONTROL ?? env.RECORDLY_AGENT_CONTROL);
	if (port === null) return null;
	const desktop: AgentDesktop | null = options.createDesktop
		? options.createDesktop()
		: HyprlandDesktop.detect(env);
	if (!desktop) {
		console.warn("[agent-control] This desktop is not supported yet; not starting.");
		return null;
	}
	const url = `http://127.0.0.1:${port}/mcp`;
	const token = loadOrCreateToken(options.configPath, url);
	const state: ControlState = {};
	const enqueue = createActionQueue();
	let scriptPath: string | null = null;
	try {
		scriptPath = installPickerScript(path.dirname(options.configPath));
	} catch (error) {
		console.warn("[agent-control] Could not install the screen-share picker:", error);
	}
	const picker: PickerContext = { scriptPath, env };

	const httpServer = http.createServer(async (request, response) => {
		if (!isLoopbackRequest(request.headers, port)) return reply(response, 403, "Forbidden");
		if (!isAuthorized(request.headers.authorization, token)) {
			return reply(response, 401, "Unauthorized");
		}
		const lite = request.url === AGENT_CONTROL_PATHS.lite;
		if (request.url !== AGENT_CONTROL_PATHS.full && !lite)
			return reply(response, 404, "Not found");
		if (request.method !== "POST") return reply(response, 405, "Method not allowed");
		let body: unknown;
		try {
			body = await readJsonBody(request);
		} catch (error) {
			const status = error instanceof BodyError ? error.status : 400;
			return reply(response, status, error instanceof Error ? error.message : "Bad request");
		}
		// Stateless: a fresh server and transport per request.
		const server = createMcpServer(desktop, options.recording, state, enqueue, picker, {
			lite,
		});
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
			desktop.close?.();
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
			desktop.close?.();
			httpServer.close(() => resolve());
			// Idle keep-alive connections would otherwise hold the port open.
			httpServer.closeAllConnections();
		});
}
