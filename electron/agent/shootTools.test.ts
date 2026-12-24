import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";
import type { SavedDemoScript } from "../../src/shared/demoScript";
import type { ShootPlan, ShootRequest, ShootStatus } from "../../src/shared/shootAgain";
import type { AgentDesktop } from "./electronDesktop";
import { describeShoot, guardSteps, registerShootTools } from "./shootTools";
import { createStepLog } from "./stepLog";
import type { ShootAgain } from "./steps/shootAgain";

const click = { id: "a", action: "click", label: "New project", at: { cx: 0.5, cy: 0.5 } } as const;
const playing: ShootStatus = {
	version: 4,
	phase: "playing",
	asks: "agent",
	projectPath: "/projects/Demo.showrun",
	name: "Demo",
	step: { index: 3, count: 12, step: click },
};
const asking: ShootStatus = {
	...playing,
	question: {
		id: 7,
		kind: "missing",
		maybe: "Add project",
		step: click,
		answers: ["again", "label", "point", "skip", "stop"],
	},
};
const done: ShootStatus = {
	...playing,
	phase: "done",
	result: {
		projectPath: "/projects/Demo (take 2).showrun",
		report: {
			lengthMs: { before: 42_000, after: 40_500 },
			notes: [
				{ about: "blurs", text: "A blur was moved.", check: true },
				{ about: "zooms", text: "2 zooms moved with their buttons." },
			],
		},
	},
};

async function connect(
	plan: Partial<ShootPlan> = {},
	open: { path: string | null; isUnsaved: boolean } = {
		path: "/projects/Demo.showrun",
		isUnsaved: false,
	},
) {
	let status: ShootStatus | null = null;
	const session = {
		describe: vi.fn(async (projectPath: string) => ({
			projectPath,
			name: "Demo",
			count: 12,
			privateTexts: [],
			target: { kind: "window", title: "Taskbook" },
			sources: { screens: [], windows: [], match: { window: "7" } },
			...plan,
		})),
		start: vi.fn(async (_request: ShootRequest, _asks: string) => {
			status = asking;
			return playing;
		}),
		settled: async () => status,
		status: () => status,
		answer: vi.fn((id: number, _answer: unknown) => {
			if (id !== 7) return false;
			status = done;
			return true;
		}),
		stop: vi.fn(() => {
			status = { ...playing, phase: "stopped" };
		}),
		pointAt: ({ x }: { x: number }) => (x > 0 ? { cx: x / 100, cy: 0.5 } : null),
	};
	const desktop = {
		name: "Test",
		monitors: async () => [{ name: "one", focused: true }],
		windows: async () => [{ address: "9", title: "Editor", appClass: "code" }],
	} as unknown as AgentDesktop;
	const saveScript = vi.fn(
		async (_projectPath: string, file: string): Promise<SavedDemoScript> => ({
			path: file,
			command: "showrun shoot demo.yaml",
			variables: [],
			isTargetUnknown: false,
		}),
	);
	const server = new McpServer({ name: "test", version: "1" });
	registerShootTools(server, {
		service: {
			session: session as unknown as ShootAgain,
			openProject: () => open,
			saveScript,
		},
		desktop,
		toDesktop: async (_monitor, { x, y }) => ({ x: x - 10, y }),
	});
	const client = new Client({ name: "test", version: "1" });
	const [there, here] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(there), client.connect(here)]);
	const call = async (name: string, args: Record<string, unknown> = {}) => {
		const result = await client.callTool({ name, arguments: args });
		return (result.content as { text: string }[])[0].text;
	};
	return { call, session, saveScript };
}

describe("shooting a demo again for an agent", () => {
	it("takes the project in the editor, and answers with the first question", async () => {
		const { call, session } = await connect();
		const said = await call("shoot_again", { new_labels: true });
		expect(session.start).toHaveBeenCalledWith(
			{ projectPath: "/projects/Demo.showrun", texts: {}, newLabels: true },
			"agent",
		);
		expect(said).toContain("Question 7, Step 3 of 12: Click “New project”");
		expect(said).toContain("Is it called “Add project” now?");
		expect(said).toContain("- label: it has another name now");
		expect(said).not.toContain("same_place");
		expect(await call("shoot_status")).toBe(said);
	});

	it("passes the answer on, and says what came out", async () => {
		const { call, session } = await connect();
		await call("shoot_again", { screen: "one" });
		expect(session.start.mock.calls[0][0]).toMatchObject({ record: { screen: "one" } });
		expect(await call("shoot_answer", { question: 6, answer: "skip" })).toMatch(
			/^Question 6 isn't open any more\. Question 7/,
		);
		expect(await call("shoot_answer", { question: 7, answer: "label" })).toContain("Give the");
		expect(await call("shoot_answer", { question: 7, answer: "point", x: 5, y: 5 })).toContain(
			"outside",
		);
		const said = await call("shoot_answer", { question: 7, answer: "point", x: 60, y: 5 });
		expect(session.answer).toHaveBeenLastCalledWith(7, {
			do: "point",
			at: { cx: 0.5, cy: 0.5 },
		});
		expect(said).toBe(
			[
				"Done. The new project is /projects/Demo (take 2).showrun. The old one is unchanged.",
				"Length: 40.5 s, before 42.0 s.",
				"Check these with the user:",
				"- A blur was moved.",
				"- 2 zooms moved with their buttons.",
			].join("\n"),
		);
	});

	it("says what it needs first", async () => {
		const closed = await connect({}, { path: null, isUnsaved: false });
		expect(await closed.call("shoot_again")).toContain("No project is open");
		const unsaved = await connect({}, { path: "/projects/Demo.showrun", isUnsaved: true });
		expect(await unsaved.call("shoot_again")).toContain("aren't saved");

		const secret = await connect({ privateTexts: [{ id: "b", index: 4, field: "Password" }] });
		expect(await secret.call("shoot_again")).toContain('- "b": step 4, in Password');
		await secret.call("shoot_again", { private_texts: { b: "" } });
		expect(secret.session.start).toHaveBeenCalledTimes(1);

		const away = await connect({ sources: { screens: [], windows: [] } });
		const said = await away.call("shoot_again");
		expect(said).toContain('"Taskbook", which isn\'t open');
		expect(said).toContain('window "9": Editor');
		expect(away.session.start).not.toHaveBeenCalled();
		await away.call("shoot_again", { window: "9" });
		expect(away.session.start.mock.calls[0][0]).toMatchObject({ record: { window: "9" } });

		const web = await connect({
			target: { kind: "web", url: "http://localhost" },
			sources: undefined,
		});
		await web.call("shoot_again");
		expect(web.session.start).toHaveBeenCalled();
	});

	it("saves a demo as a script", async () => {
		const file = path.join(os.tmpdir(), "nothing-here", "demo.yaml");
		const { call, saveScript } = await connect();
		expect(await call("save_as_script", { file })).toBe(
			`Saved ${file}. Shoot it again with: showrun shoot demo.yaml`,
		);
		expect(saveScript).toHaveBeenLastCalledWith("/projects/Demo.showrun", file);

		saveScript.mockResolvedValueOnce({
			path: file,
			command: "showrun shoot demo.yaml",
			variables: ["SHOWRUN_TEXT_PASSWORD"],
			isTargetUnknown: true,
		});
		const said = await call("save_as_script", { file, project: "/projects/Other.showrun" });
		expect(said).toContain("SHOWRUN_TEXT_PASSWORD");
		expect(said).toContain('Set "record" in it');

		const there = fileURLToPath(import.meta.url);
		expect(await call("save_as_script", { file: there })).toContain("Pass overwrite");
		expect(saveScript).toHaveBeenCalledTimes(2);
		await call("save_as_script", { file: there, overwrite: true });
		expect(saveScript).toHaveBeenCalledTimes(3);

		const unsaved = await connect({}, { path: "/projects/Demo.showrun", isUnsaved: true });
		expect(await unsaved.call("save_as_script", { file })).toContain("aren't saved");
		expect(await unsaved.call("save_as_script", { file, project: "/other" })).toContain(
			"Saved",
		);
	});

	it("can be stopped", async () => {
		const { call, session } = await connect();
		expect(await call("shoot_stop")).toBe("No demo is being shot again.");
		await call("shoot_again");
		expect(await call("shoot_stop")).toContain("Stopped at step 3 of 12");
		await call("shoot_stop");
		expect(session.stop).toHaveBeenCalledTimes(1);
	});
});

describe("describeShoot", () => {
	it("says how far it is", () => {
		const at = (patch: Partial<ShootStatus>) => describeShoot({ ...playing, ...patch });
		expect(at({ phase: "reading", progress: 0.42 })).toContain('last take of "Demo", 42%');
		expect(at({ phase: "starting" })).toContain("Starting to record");
		expect(at({})).toContain("Step 3 of 12: Click “New project”");
		expect(at({ phase: "saving", progress: 0.1 })).toContain("10%");
		expect(at({ phase: "failed", message: "Disk full." })).toContain("Disk full.");
		expect(
			at({
				step: undefined,
				question: { id: 1, kind: "start", step: click, answers: ["again"] },
			}),
		).toMatch(/^Question 1, before the first step \(Click “New project”\)/);
	});
});

describe("guardSteps", () => {
	it("keeps the mouse to itself while it plays, and what fixes a step out of the take", async () => {
		const now = { isPlaying: true, isAsking: false };
		const session = {
			isPlaying: () => now.isPlaying,
			isAsking: () => now.isAsking,
		} as ShootAgain;
		const log = createStepLog({ elapsedMs: () => 5, area: () => null });
		log.begin();
		const steps = guardSteps(log, session);
		const work = async () => "Clicked";
		await expect(steps.record("click", undefined, work)).rejects.toThrow("shoot_status");
		expect(steps.chapter("One")).toBe(false);
		Object.assign(now, { isPlaying: false, isAsking: true });
		expect(await steps.record("click", undefined, work)).toBe("Clicked");
		expect(steps.chapter("One")).toBe(false);
		expect(log.current()?.steps).toEqual([]);
		now.isAsking = false;
		expect(await steps.record("click", undefined, work)).toBe("Clicked");
		expect(log.current()?.steps).toHaveLength(1);
	});
});
