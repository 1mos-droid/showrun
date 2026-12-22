import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { allowed } from "./authorization.mjs";
import { desktopConfigPath, readDesktopConfig, registerDesktop } from "./desktop.mjs";

const token = "t".repeat(43);

test("finds Showrun's desktop control settings next to the agent directory", () => {
	assert.equal(
		desktopConfigPath({ RECORDLY_AGENT_DIR: "/home/me/.config/Showrun/mcp" }),
		"/home/me/.config/Showrun/agent-control.json",
	);
	assert.equal(desktopConfigPath({}), null);
});

test("accepts only a loopback desktop control server", async () => {
	const dir = await mkdtemp(join(tmpdir(), "desktop-config-"));
	try {
		const file = join(dir, "agent-control.json");
		await writeFile(file, JSON.stringify({ url: "http://127.0.0.1:47615/mcp", token }));
		assert.equal((await readDesktopConfig(file)).url.port, "47615");
		await writeFile(file, JSON.stringify({ url: "http://evil.example:47615/mcp", token }));
		assert.equal(await readDesktopConfig(file), null);
		await writeFile(
			file,
			JSON.stringify({ url: "http://127.0.0.1:47615/mcp", token: "short" }),
		);
		assert.equal(await readDesktopConfig(file), null);
		assert.equal(await readDesktopConfig(join(dir, "missing.json")), null);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("only full access gets desktop control", () => {
	assert.equal(allowed("full", "desktop_click_text"), true);
	assert.equal(allowed("edit", "desktop_click_text"), false);
	assert.equal(allowed("capture", "desktop"), false);
	assert.equal(allowed("custom:read,edit,export,capture,demo", "desktop"), false);
});

/** A stand-in for Showrun's desktop control server, reached in memory. */
async function fakeShowrun(calls) {
	const remote = new McpServer({ name: "showrun-agent", version: "0" });
	const { z } = await import("zod");
	remote.registerTool(
		"click_text",
		{
			description: "Click a label.",
			inputSchema: { text: z.string(), nth: z.number().optional() },
		},
		async (args) => {
			calls.push(args);
			return { content: [{ type: "text", text: `clicked "${args.text}"` }] };
		},
	);
	const [a, b] = InMemoryTransport.createLinkedPair();
	await remote.connect(a);
	const client = new Client({ name: "bridge", version: "0" });
	await client.connect(b);
	return { client, tools: (await client.listTools()).tools };
}

test("forwards desktop tools while Showrun's switch is on, and hides them when it goes off", async () => {
	const dir = await mkdtemp(join(tmpdir(), "desktop-bridge-"));
	const configPath = join(dir, "agent-control.json");
	await writeFile(configPath, JSON.stringify({ url: "http://127.0.0.1:47615/mcp", token }));
	const calls = [];
	let access = true;
	const server = new McpServer({ name: "recordly", version: "0" });
	// The editor's own tool, so tools/list exists before desktop tools arrive.
	server.registerTool("list_projects", { description: "List." }, async () => ({ content: [] }));
	const stop = registerDesktop({
		server,
		canUse: async () => access,
		configPath,
		pollMs: 20,
		open: () => fakeShowrun(calls),
	});
	const [a, b] = InMemoryTransport.createLinkedPair();
	await server.connect(a);
	const agent = new Client({ name: "agent", version: "0" });
	await agent.connect(b);
	try {
		let names = [];
		for (let i = 0; i < 50 && !names.includes("desktop_click_text"); i++) {
			await new Promise((r) => setTimeout(r, 20));
			names = (await agent.listTools()).tools.map((t) => t.name);
		}
		assert.ok(names.includes("desktop_click_text"));
		const listed = (await agent.listTools()).tools.find((t) => t.name === "desktop_click_text");
		assert.deepEqual(listed.inputSchema.required, ["text"]);
		const result = await agent.callTool({
			name: "desktop_click_text",
			arguments: { text: "Save" },
		});
		assert.equal(result.content[0].text, 'clicked "Save"');
		assert.deepEqual(calls, [{ text: "Save" }]);

		access = false;
		const denied = await agent.callTool({
			name: "desktop_click_text",
			arguments: { text: "Save" },
		});
		assert.equal(denied.isError, true);
		assert.equal(calls.length, 1);

		// Without Showrun's settings or its server, the tools go away.
		await rm(configPath);
		for (let i = 0; i < 50 && names.includes("desktop_click_text"); i++) {
			await new Promise((r) => setTimeout(r, 20));
			names = (await agent.listTools()).tools.map((t) => t.name);
		}
		assert.ok(!names.includes("desktop_click_text"));
	} finally {
		stop();
		await agent.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("a slow desktop action is not reported as desktop control being off", async () => {
	const dir = await mkdtemp(join(tmpdir(), "desktop-bridge-"));
	const configPath = join(dir, "agent-control.json");
	await writeFile(configPath, JSON.stringify({ url: "http://127.0.0.1:47615/mcp", token }));
	const handlers = new Map();
	const handles = [];
	const server = {
		registerTool(name, _config, run) {
			handlers.set(name, run);
			const handle = {
				enabled: true,
				disable: () => {
					handle.enabled = false;
				},
			};
			handles.push(handle);
			return handle;
		},
	};
	let timeout;
	const client = {
		ping: async () => ({}),
		close: async () => undefined,
		callTool: async (_request, _schema, options) => {
			timeout = options?.timeout;
			throw new McpError(ErrorCode.RequestTimeout, "Request timed out");
		},
	};
	const stop = registerDesktop({
		server,
		canUse: async () => true,
		configPath,
		pollMs: 20,
		open: async () => ({ client, tools: [{ name: "start_recording" }] }),
	});
	try {
		for (let i = 0; i < 50 && !handlers.size; i++) await new Promise((r) => setTimeout(r, 20));
		const result = await handlers.get("desktop_start_recording")({});
		// The person may take the server's full three minutes to answer a dialog.
		assert.ok(timeout > 180_000);
		assert.equal(result.isError, true);
		assert.match(result.content[0].text, /still be running/);
		assert.equal(handles[0].enabled, true);
	} finally {
		stop();
		await rm(dir, { recursive: true, force: true });
	}
});
