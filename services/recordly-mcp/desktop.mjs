import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

// Brings Showrun's desktop control (screenshots, mouse, keyboard, recording
// any window) into the connection every agent app already has from Connect
// agents. The desktop control server runs inside Showrun when its switch is
// on; this forwards its tools as desktop_* so no app needs a second server,
// an address or a token pasted in. Tools appear when the switch is turned on
// and go away when it is turned off, without restarting the agent app.

export const DESKTOP_PREFIX = "desktop_";
const POLL_MS = 5000;
const CONNECT_TIMEOUT_MS = 2000;
// Longer than the slowest tool: start_recording waits up to three minutes for
// the person to answer the system's sharing dialog. The SDK's default is one.
export const TOOL_TIMEOUT_MS = 240_000;

/** Where Showrun writes the desktop control address and token. */
export function desktopConfigPath(env = process.env) {
	if (env.SHOWRUN_DESKTOP_CONTROL_CONFIG) return env.SHOWRUN_DESKTOP_CONTROL_CONFIG;
	// The agent directory is <userData>/mcp; the config sits in <userData>.
	return env.RECORDLY_AGENT_DIR
		? join(dirname(env.RECORDLY_AGENT_DIR), "agent-control.json")
		: null;
}

/** Reads the address and token, accepting only a loopback server. */
export async function readDesktopConfig(file) {
	if (!file) return null;
	try {
		const { url, token } = JSON.parse(await readFile(file, "utf8"));
		if (typeof token !== "string" || !/^[A-Za-z0-9_-]{32,}$/.test(token)) return null;
		const parsed = new URL(url);
		if (
			parsed.protocol !== "http:" ||
			!["127.0.0.1", "localhost"].includes(parsed.hostname) ||
			parsed.pathname !== "/mcp"
		)
			return null;
		return { url: parsed, token };
	} catch {
		return null;
	}
}

async function connect(config) {
	const client = new Client({ name: "showrun-editor-agent", version: "1.0.0" });
	const transport = new StreamableHTTPClientTransport(config.url, {
		requestInit: { headers: { Authorization: `Bearer ${config.token}` } },
	});
	const timeout = new Promise((_, reject) =>
		setTimeout(() => reject(new Error("timeout")), CONNECT_TIMEOUT_MS).unref?.(),
	);
	await Promise.race([client.connect(transport), timeout]);
	const { tools } = await Promise.race([client.listTools(), timeout]);
	return { client, tools };
}

const unavailable = {
	isError: true,
	content: [
		{
			type: "text",
			text: "Desktop control is off. Turn it on in Showrun under Connect agents, then try again.",
		},
	],
};

const timedOut = {
	isError: true,
	content: [
		{
			type: "text",
			text: "The desktop action is taking too long and may still be running. Take a screenshot or check recording_status before trying again.",
		},
	],
};

/**
 * Registers the desktop control tools while Showrun's server answers.
 * `canUse` is checked before every call, so revoking access in Showrun stops
 * them at once. Returns a function that stops watching.
 */
export function registerDesktop({
	server,
	canUse,
	configPath = desktopConfigPath(),
	pollMs = POLL_MS,
	open = connect,
}) {
	/** @type {Map<string, import("@modelcontextprotocol/sdk/server/mcp.js").RegisteredTool>} */
	const registered = new Map();
	let remote = null;
	let stopped = false;
	let checking = false;

	const forget = () => {
		remote?.client.close().catch(() => undefined);
		remote = null;
		for (const handle of registered.values()) if (handle.enabled) handle.disable();
	};

	async function check() {
		if (stopped || checking) return;
		checking = true;
		try {
			const config = await readDesktopConfig(configPath);
			if (!config) return forget();
			if (remote) {
				// Still answering? A ping is the cheapest request.
				try {
					await remote.client.ping();
					return;
				} catch {
					forget();
				}
			}
			let next;
			try {
				next = await open(config);
			} catch {
				return forget();
			}
			if (stopped) return void next.client.close().catch(() => undefined);
			remote = next;
			for (const tool of next.tools) {
				const name = DESKTOP_PREFIX + tool.name;
				const existing = registered.get(name);
				if (existing) {
					if (!existing.enabled) existing.enable();
					continue;
				}
				let inputSchema;
				try {
					inputSchema = z.fromJSONSchema(tool.inputSchema ?? { type: "object" });
				} catch {
					continue;
				}
				registered.set(
					name,
					server.registerTool(
						name,
						{
							description: `Desktop control: ${tool.description ?? tool.name}`,
							inputSchema,
							annotations: { openWorldHint: true },
						},
						async (args) => {
							if (!(await canUse())) {
								return {
									isError: true,
									content: [
										{
											type: "text",
											text: "Access revoked. Check Showrun's Connect agents.",
										},
									],
								};
							}
							if (!remote) return unavailable;
							try {
								return await remote.client.callTool(
									{ name: tool.name, arguments: args },
									undefined,
									{ timeout: TOOL_TIMEOUT_MS },
								);
							} catch (error) {
								// Slow is not off: the action may still be running.
								if (
									error instanceof McpError &&
									error.code === ErrorCode.RequestTimeout
								)
									return timedOut;
								forget();
								return unavailable;
							}
						},
					),
				);
			}
		} finally {
			checking = false;
		}
	}

	void check();
	const timer = setInterval(() => void check(), pollMs);
	timer.unref?.();
	return () => {
		stopped = true;
		clearInterval(timer);
		forget();
	};
}
