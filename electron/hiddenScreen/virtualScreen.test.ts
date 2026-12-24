import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { connectX11 } from "../ipc/cursor/x11Connection";
import { startVirtualScreen, whatIsMissing } from "./virtualScreen";

const env = { ...process.env };

describe("a screen that nobody sees", () => {
	it("says what is missing and how to get it", () => {
		expect(whatIsMissing({ PATH: "/nowhere" } as unknown as NodeJS.ProcessEnv)).toContain(
			'"sudo apt install xvfb openbox xdotool"',
		);
	});

	it.skipIf(process.platform !== "linux" || whatIsMissing(env) !== null)(
		"lets in only who has its key, and cleans up",
		{ timeout: 20_000 },
		async () => {
			const [screen, other] = await Promise.all([
				startVirtualScreen({ width: 800, height: 600 }, env),
				startVirtualScreen({ width: 640, height: 480 }, env),
			]);
			try {
				expect(screen.env.DISPLAY).not.toBe(other.env.DISPLAY);
				const inside = await connectX11({ ...env, ...screen.env });
				expect(inside?.root).toBeGreaterThan(0);
				inside?.close();
				const { DISPLAY } = screen.env;
				const { XAUTHORITY } = other.env;
				expect(await connectX11({ ...env, DISPLAY, XAUTHORITY })).toBeNull();
			} finally {
				await Promise.all([screen.stop(), other.stop()]);
			}
			const folder = path.dirname(screen.env.XAUTHORITY);
			await expect.poll(() => existsSync(folder)).toBe(false);
		},
	);
});
