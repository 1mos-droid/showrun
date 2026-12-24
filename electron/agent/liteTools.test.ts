import fs from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { expect, it, vi } from "vitest";
import type { Monitor } from "./hyprlandDesktop";
import { registerLiteTools } from "./liteTools";
import { createStepLog } from "./stepLog";

const tsv = fs.readFileSync(path.join(__dirname, "fixtures", "tesseract-save-dialog.tsv"), "utf8");

it("logs a clicked label with its place in the recording", async () => {
	// A screen to the right of another one, whose screenshots are half its size.
	const monitor: Monitor = {
		name: "right",
		id: 1,
		focused: true,
		x: 1000,
		y: 0,
		width: 1200,
		height: 800,
		imageScale: 0.5,
	};
	const desktop = {
		screenshot: async () => Buffer.from("picture"),
		cursor: async () => ({ x: 0, y: 0 }),
		moveTo: vi.fn(async () => undefined),
		click: vi.fn(async () => undefined),
	};
	const steps = createStepLog({
		elapsedMs: () => 0,
		area: () => ({ x: 1000, y: 0, width: 1200, height: 800 }),
	});
	const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
	registerLiteTools(
		{
			registerTool: (name: string, _: unknown, run: never) => tools.set(name, run),
		} as unknown as McpServer,
		{
			desktop: desktop as never,
			monitorFor: async () => monitor,
			rememberMonitor: () => undefined,
			enqueue: (action) => action(),
			steps,
			ocr: async () => tsv,
			prepare: async (image) => ({ image, scale: 1 }),
		},
	);
	steps.setTarget({ kind: "screen", name: "right" });
	steps.begin();
	await tools.get("click_text")?.({ text: "Save", nth: 1, note: "Keep it" });
	const [step] = steps.current().steps;
	expect(step).toMatchObject({ action: "click", label: "Save", note: "Keep it", count: 1 });
	// The button to its left tells it from another "Save".
	expect(step.near?.text).toBe("Don't Save");
	// The click lands in the middle of the label that was read.
	const { at, box } = step;
	if (!at || !box) throw new Error("no place");
	expect(at.cx).toBeCloseTo(box.x + box.width / 2, 2);
	expect(at.cy).toBeCloseTo(box.y + box.height / 2, 2);
	expect(desktop.moveTo).toHaveBeenCalledWith({
		x: Math.round(1000 + at.cx * 1200),
		y: Math.round(at.cy * 800),
	});
	expect(steps.current().target).toEqual({
		kind: "screen",
		name: "right",
		size: { width: 1200, height: 800 },
	});
});
