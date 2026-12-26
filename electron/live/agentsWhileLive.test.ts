import { describe, expect, it, vi } from "vitest";
import type { AgentDesktop } from "../agent/electronDesktop";
import { refuseWhileLive, untouchedWhileLive } from "./agentsWhileLive";

const call = (name: string) => ({ id: 7, method: "tools/call", params: { name } });

describe("agents while someone is live", () => {
	it("keeps them off the screen that other people see", () => {
		for (const name of ["click", "type_text", "screenshot", "start_recording", "run_steps"]) {
			const answer = JSON.parse(refuseWhileLive(call(name), false) ?? "null");
			expect(answer).toMatchObject({ id: 7, result: { isError: true } });
			expect(answer.result.content[0].text).toContain("The user is live");
		}
	});

	it("lets them open a screen of their own", () => {
		for (const name of ["open_hidden_screen", "close_hidden_screen", "open_phone"])
			expect(refuseWhileLive(call(name), false)).toBeNull();
		expect(refuseWhileLive({ method: "tools/list" }, false)).toBeNull();
		expect(refuseWhileLive(null, false)).toBeNull();
	});

	it("lets them work on the phone, but not shoot a demo on the screen again", () => {
		expect(refuseWhileLive(call("click"), true)).toBeNull();
		expect(refuseWhileLive(call("shoot_again"), true)).not.toBeNull();
	});

	it("stops steps that were already going on", async () => {
		const click = vi.fn(async () => undefined);
		let isLive = false;
		const desktop = untouchedWhileLive(
			{ name: "X11", click } as unknown as AgentDesktop,
			() => isLive,
		);
		await desktop.click("left", 1);
		isLive = true;
		await expect(desktop.click("left", 1)).rejects.toThrow("The user is live");
		expect(click).toHaveBeenCalledTimes(1);
		expect(desktop.name).toBe("X11");
	});
});
