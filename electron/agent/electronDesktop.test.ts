import { describe, expect, it, vi } from "vitest";
import {
	type CapturedScreen,
	ElectronDesktop,
	type InputDriver,
	monitorNames,
} from "./electronDesktop";

function fakeInput(): InputDriver & { calls: string[] } {
	const calls: string[] = [];
	return {
		calls,
		glide: vi.fn(async (points) => {
			calls.push(`glide ${points.length} to ${points.at(-1)?.x},${points.at(-1)?.y}`);
		}),
		button: vi.fn(async (button, action, count) => {
			calls.push(`${button} ${action}${count ? ` ${count}` : ""}`);
		}),
		scroll: vi.fn(async (dx, dy) => {
			calls.push(`scroll ${dx} ${dy}`);
		}),
		type: vi.fn(async (text) => {
			calls.push(`type ${text}`);
		}),
		keys: vi.fn(async (chord) => {
			calls.push(`keys ${chord.modifiers.join("+")}|${chord.key}`);
		}),
		focus: vi.fn(async (window) => {
			calls.push(`focus ${window.address}`);
		}),
	};
}

function screenFor(id: string): CapturedScreen {
	return {
		displayId: id,
		toPNG: () => Buffer.from(`png ${id}`),
		toJPEG: (quality) => Buffer.from(`jpeg ${id} ${quality}`),
	};
}

function make(cursor = { x: 100, y: 100 }, displayIds = ["1", "2"]) {
	const input = fakeInput();
	const captureScreens = vi.fn(async () => displayIds.map(screenFor));
	const desktop = new ElectronDesktop({
		name: "Test",
		displays: {
			getAllDisplays: () => [
				{
					id: 1,
					label: "Built-in",
					bounds: { x: 0, y: 0, width: 1920, height: 1080 },
					scaleFactor: 1,
				},
				{
					id: 2,
					label: "",
					bounds: { x: 1920, y: 0, width: 3840, height: 2160 },
					scaleFactor: 2,
				},
			],
			getCursorScreenPoint: () => cursor,
			getDisplayNearestPoint: (point) => ({ id: point.x >= 1920 ? 2 : 1 }),
		},
		captureScreens,
		listWindows: async () => [{ id: "window:42:0", name: "Notes", appName: "TextEdit" }],
		input,
	});
	return { desktop, input, captureScreens };
}

describe("ElectronDesktop", () => {
	it("names monitors so agents can type them back", async () => {
		const { desktop } = make({ x: 2000, y: 10 });
		const monitors = await desktop.monitors();
		expect(monitors.map((m) => [m.name, m.focused])).toEqual([
			["Built-in", false],
			["display-2", true],
		]);
		// Screenshots stay within the edge models read well.
		expect(monitors[0].imageScale).toBeCloseTo(1568 / 1920);
		expect(monitors[1].imageScale).toBeCloseTo(1568 / 3840);
		expect((await desktop.monitor()).name).toBe("display-2");
		await expect(desktop.monitor("nope")).rejects.toThrow(/Built-in, display-2/);
	});

	it("gives duplicate labels their own names", () => {
		const names = monitorNames([
			{ id: 5, label: "DELL" },
			{ id: 6, label: "DELL" },
		]);
		expect([...names.values()]).toEqual(["DELL", "display-6"]);
	});

	it("takes the screenshot of the asked monitor at the asked size", async () => {
		const { desktop, captureScreens } = make();
		const second = await desktop.monitor("display-2");
		expect(String(await desktop.screenshot(second, { scale: 0.25 }))).toBe("png 2");
		expect(captureScreens).toHaveBeenCalledWith({ width: 960, height: 540 });
		expect(String(await desktop.screenshot(second, { format: "jpeg", quality: 60 }))).toBe(
			"jpeg 2 60",
		);
	});

	it("matches screens by order where the id is missing", async () => {
		const { desktop } = make(undefined, ["", ""]);
		const second = await desktop.monitor("display-2");
		const shot = await desktop.screenshot(second);
		expect(shot).toBeInstanceOf(Buffer);
	});

	it("glides the pointer, clicks, drags, scrolls, types and presses keys", async () => {
		const { desktop, input } = make();
		await desktop.moveTo({ x: 500, y: 400 });
		await desktop.click("right", 2);
		await desktop.drag({ x: 10, y: 10 }, { x: 300, y: 300 });
		await desktop.scroll(0, 3);
		await desktop.typeText("héllo");
		await desktop.pressKeys("cmd+shift+4");
		await desktop.focusWindow("window:42:0");
		expect(input.calls).toEqual([
			expect.stringMatching(/^glide \d+ to 500,400$/),
			"right click 2",
			expect.stringMatching(/^glide \d+ to 10,10$/),
			"left down",
			expect.stringMatching(/^glide \d+ to 300,300$/),
			"left up",
			"scroll 0 1",
			"scroll 0 1",
			"scroll 0 1",
			"type héllo",
			"keys super+shift|4",
			"focus window:42:0",
		]);
		await expect(desktop.focusWindow("window:9:0")).rejects.toThrow(/No open window/);
	});

	it("trusts the input driver's pointer position over Electron's", async () => {
		const { desktop, input } = make({ x: 5, y: 5 });
		input.cursor = async () => ({ x: 2500, y: 40 });
		expect(await desktop.cursor()).toEqual({ x: 2500, y: 40 });
		expect((await desktop.monitor()).name).toBe("display-2");
		input.cursor = async () => {
			throw new Error("gone");
		};
		expect(await desktop.cursor()).toEqual({ x: 5, y: 5 });
	});

	it("lets go of the button when a drag fails", async () => {
		const { desktop, input } = make();
		vi.mocked(input.glide).mockImplementationOnce(async () => undefined);
		vi.mocked(input.glide).mockRejectedValueOnce(new Error("stuck"));
		await expect(desktop.drag({ x: 1, y: 1 }, { x: 2, y: 2 })).rejects.toThrow("stuck");
		expect(input.calls.at(-1)).toBe("left up");
	});
});
