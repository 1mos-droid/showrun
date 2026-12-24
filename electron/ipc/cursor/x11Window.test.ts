import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findX11Cookie } from "./x11Connection";
import { standInX11 } from "./x11Server.fixture";
import { readX11WindowBounds } from "./x11Window";

const field = (value: string | Buffer) => {
	const data = Buffer.from(value);
	const size = Buffer.alloc(2);
	size.writeUInt16BE(data.length);
	return Buffer.concat([size, data]);
};
const entry = (display: string, name: string, data: string) =>
	Buffer.concat([Buffer.from([1, 0]), ...["computer", display, name, data].map(field)]);

describe("asking the X server", () => {
	afterEach(() => vi.restoreAllMocks());

	it("tells where a window is, and nothing about one that is gone", async () => {
		const window = { x: -40, y: 60, width: 960, height: 640 };
		const server = standInX11({ window });
		vi.spyOn(net, "connect").mockImplementation(() => server.connect() as net.Socket);
		const env = { DISPLAY: ":5", XAUTHORITY: "/nowhere" };
		expect(await readX11WindowBounds(7, env)).toEqual(window);
		server.window = undefined;
		expect(await readX11WindowBounds(7, env)).toBeNull();
		await vi.waitFor(() => expect(server.isOpen).toBe(false));
	});

	it("finds the cookie of the right display", () => {
		const file = Buffer.concat([
			entry("1", "MIT-MAGIC-COOKIE-1", "another one"),
			entry("0", "XDM-AUTHORIZATION-1", "another way"),
			entry("0", "MIT-MAGIC-COOKIE-1", "the cookie"),
		]);
		expect(findX11Cookie(file, "0")?.toString()).toBe("the cookie");
		expect(findX11Cookie(file, "2")).toBeNull();
		expect(findX11Cookie(entry("", "MIT-MAGIC-COOKIE-1", "for all"), "7")?.toString()).toBe(
			"for all",
		);
		expect(findX11Cookie(Buffer.alloc(0), "0")).toBeNull();
	});

	it("knows nothing without a display, or when nobody answers", async () => {
		expect(await readX11WindowBounds(1, {})).toBeNull();
		expect(await readX11WindowBounds(1, { DISPLAY: "far.away:10.0" })).toBeNull();
		expect(await readX11WindowBounds(1, { DISPLAY: ":64999" })).toBeNull();
	});
});
