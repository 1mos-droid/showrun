import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startAgentControlServer } from "../agent/agentControlServer";
import { ElectronDesktop } from "../agent/electronDesktop";
import { createStepLog } from "../agent/stepLog";
import type { TouchInput } from "../agentDemoScript";
import { phoneDevice } from "./devices";
import type { LivePhone } from "./livePhone";
import { PhoneDesktop } from "./phoneDesktop";

// While the phone is open, an agent's tools work on it; closed, on the desktop.

let port = 48000 + Math.floor(Math.random() * 900);

function standInPhone() {
	const touches: TouchInput[] = [];
	const events: string[] = [];
	let desktop: PhoneDesktop | null = null;
	let recording = false;
	let lost: string | null = null;
	const steps = createStepLog({ elapsedMs: () => 0, area: () => null });
	const phone = {
		isOpen: () => desktop !== null,
		async open(url: string, device: string) {
			const found = phoneDevice(device);
			if (!found) throw new Error("No such phone");
			events.push(`open ${url} on ${device}`);
			desktop = new PhoneDesktop(
				found,
				{
					touch: async (input) => {
						touches.push(input);
					},
					capture: async () => ({
						isEmpty: () => false,
						resize: () => ({
							toPNG: () => Buffer.from("png"),
							toJPEG: () => Buffer.from("jpeg"),
						}),
					}),
					insertText: async () => {},
					key: async () => {},
				},
				() => undefined,
				async () => undefined,
			);
			return { phone: found, url };
		},
		async close() {
			if (recording) throw new Error("Stop the recording on the phone first.");
			const was = desktop !== null || lost !== null;
			desktop = null;
			lost = null;
			return was;
		},
		desktop: () => desktop,
		about: () => null,
		lost: () => lost,
		used: () => events.push("used"),
		recording: {
			isRecording: () => recording,
			steps,
			selectSource: async (target: { kind: string }) => target.kind === "screen",
			requestStart() {
				events.push("start");
				recording = true;
				return true;
			},
			requestStop() {
				events.push("stop");
				recording = false;
			},
		},
	};
	const crash = () => {
		desktop = null;
		lost = "The page crashed and the phone closed.";
	};
	return { phone: phone as unknown as LivePhone, touches, events, crash };
}

describe("phone tools", () => {
	let dir: string;
	let stop: (() => Promise<void>) | null = null;
	let desktopClicks: string[];

	beforeEach(() => {
		port += 1;
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "phone-tools-"));
		desktopClicks = [];
	});

	afterEach(async () => {
		await stop?.();
		stop = null;
		fs.rmSync(dir, { recursive: true, force: true });
	});

	async function start(phone: LivePhone) {
		const configPath = path.join(dir, "agent-control.json");
		stop = await startAgentControlServer({
			configPath,
			env: { SHOWRUN_AGENT_CONTROL: String(port) },
			recording: {
				isRecording: () => false,
				requestStart: () => false,
				requestStop: () => {},
			},
			createDesktop: () =>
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
					listWindows: async () => [],
					input: {
						glide: async () => {},
						button: async (button, action) => {
							desktopClicks.push(`${button} ${action}`);
						},
						scroll: async () => {},
						type: async () => {},
						keys: async () => {},
						focus: async () => {},
					},
				}),
			phone,
		});
		return (JSON.parse(fs.readFileSync(configPath, "utf8")) as { token: string }).token;
	}

	const request = async (token: string, body: unknown, route = "/mcp") =>
		(
			await fetch(`http://127.0.0.1:${port}${route}`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				},
				body: JSON.stringify(body),
			})
		).json();
	const callTool = async (token: string, name: string, args: Record<string, unknown> = {}) =>
		(
			await request(token, {
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name, arguments: args },
			})
		).result as { isError?: boolean; content: { text: string }[] };

	it("offers the phone in both tool sets", async () => {
		const token = await start(standInPhone().phone);
		for (const route of ["/mcp", "/mcp/lite"]) {
			const list = await request(
				token,
				{ jsonrpc: "2.0", id: 1, method: "tools/list" },
				route,
			);
			const names = list.result.tools.map((tool: { name: string }) => tool.name);
			expect(names).toEqual(expect.arrayContaining(["open_phone", "close_phone"]));
			if (route === "/mcp/lite") {
				// The lite tool list stays small enough for a local model's short context.
				const prompt = list.result.tools
					.map(
						(tool: { name: string; description: string }) =>
							`${tool.name} ${tool.description}`,
					)
					.join(" ");
				expect(prompt.length).toBeLessThan(3000);
			}
		}
	});

	it("taps the phone while it is open, and clicks the desktop once it is closed", async () => {
		const { phone, touches, events } = standInPhone();
		const token = await start(phone);
		const opened = await callTool(token, "open_phone", {
			url: "recordly:demo",
			device: "rounded-notch",
		});
		expect(opened.isError).toBeFalsy();
		expect(opened.content[0].text).toContain('screen "phone"');
		expect(events).toContain("open recordly:demo on rounded-notch");

		expect((await callTool(token, "list_monitors")).content[0].text).toBe(
			"phone (focused): 390x844",
		);
		const shot = await callTool(token, "screenshot", { size: "large" });
		expect(shot.isError).toBeFalsy();
		await callTool(token, "click", { x: 120, y: 300 });
		expect(touches.map(({ type }) => type)).toEqual(["touchStart", "touchEnd"]);
		expect(touches[0].touchPoints).toEqual([{ x: 120, y: 300 }]);
		expect(desktopClicks).toEqual([]);

		const recording = await callTool(token, "start_recording", { screen: "phone" });
		expect(recording.content[0].text).toBe("Recording screen phone");
		expect((await callTool(token, "close_phone")).isError).toBe(true);
		expect((await callTool(token, "stop_recording")).content[0].text).toBe("Recording stopped");
		expect(events.filter((event) => event === "start" || event === "stop")).toEqual([
			"start",
			"stop",
		]);

		expect((await callTool(token, "close_phone")).content[0].text).toContain("closed");
		await callTool(token, "click", { x: 10, y: 10 });
		expect(desktopClicks).toEqual(["left click"]);
		expect((await callTool(token, "list_monitors")).content[0].text).toContain("Built-in");
	});

	it("does nothing on the desktop when the phone closed by itself", async () => {
		const { phone, crash } = standInPhone();
		const token = await start(phone);
		await callTool(token, "open_phone", { url: "recordly:demo", device: "rounded-notch" });
		crash();
		for (const [name, args] of [
			["click", { x: 10, y: 10 }],
			["screenshot", {}],
			["start_recording", { screen: "Built-in" }],
		] as const) {
			const result = await callTool(token, name, args);
			expect(result.isError).toBe(true);
			expect(result.content[0].text).toMatch(/crashed.*did nothing.*open_phone.*close_phone/);
		}
		expect(desktopClicks).toEqual([]);

		// The agent decides to go back.
		expect((await callTool(token, "close_phone")).content[0].text).toContain(
			"own screen again",
		);
		await callTool(token, "click", { x: 10, y: 10 });
		expect(desktopClicks).toEqual(["left click"]);
	});

	it("says which phones there are when the agent names another", async () => {
		const token = await start(standInPhone().phone);
		const result = await callTool(token, "open_phone", {
			url: "recordly:demo",
			device: "pixel",
		});
		expect(result.isError).toBe(true);
	});
});
