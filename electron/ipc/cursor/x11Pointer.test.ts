import net from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => "/tmp" } }));

import { linuxCursorScreenPoint, setLinuxCursorScreenPoint } from "../state";
import { isLookingUp } from "./lookups";
import { followX11Pointer, startX11PointerTracking, stopX11PointerTracking } from "./x11Pointer";
import { standInX11 } from "./x11Server.fixture";

const env = { DISPLAY: ":5", XAUTHORITY: "/nowhere" };
const connect = vi.spyOn(net, "connect");
const answerWith = (server: ReturnType<typeof standInX11>) =>
	connect.mockImplementation(() => server.connect() as net.Socket);

beforeEach(() => {
	vi.stubEnv("DISPLAY", env.DISPLAY);
	vi.stubEnv("XAUTHORITY", env.XAUTHORITY);
});
afterEach(() => {
	stopX11PointerTracking();
	setLinuxCursorScreenPoint(null);
	vi.unstubAllEnvs();
	connect.mockReset();
});

it("tells where the pointer is until it is stopped, also while it rests", async () => {
	const server = standInX11({ pointer: { x: 300, y: -20 } });
	answerWith(server);
	const stopped = new AbortController();
	const points: unknown[] = [];
	await followX11Pointer(
		(point) => {
			points.push(point);
			if (points.length === 2) server.pointer = { x: 700, y: 500 };
			if (points.length === 3) stopped.abort();
		},
		stopped.signal,
		env,
	);
	expect(connect).toHaveBeenCalledExactlyOnceWith("/tmp/.X11-unix/X5");
	expect(points).toEqual([
		{ x: 300, y: -20 },
		{ x: 300, y: -20 },
		{ x: 700, y: 500 },
	]);
	expect(server.asked).toEqual([38, 38, 38]);
	await vi.waitFor(() => expect(server.isOpen).toBe(false));
});

it("ends quietly without an X server, and when the server goes away", async () => {
	const onPoint = vi.fn();
	const { signal } = new AbortController();
	await followX11Pointer(onPoint, signal, {});
	expect(connect).not.toHaveBeenCalled();

	const server = standInX11();
	let socket: net.Socket | undefined;
	connect.mockImplementation(() => {
		socket = server.connect() as net.Socket;
		return socket;
	});
	onPoint.mockImplementationOnce(() => socket?.destroy(new Error("gone")));
	await followX11Pointer(onPoint, signal, env);
	expect(onPoint).toHaveBeenCalledOnce();
});

it("keeps samples waiting until the first answer, and forgets a stopped recording", async () => {
	const server = standInX11({ pointer: { x: 12, y: 34 } });
	answerWith(server);
	startX11PointerTracking();
	expect(isLookingUp()).toBe(true);
	await vi.waitFor(() =>
		expect(linuxCursorScreenPoint).toMatchObject({ x: 12, y: 34, space: "x11-root" }),
	);
	expect(isLookingUp()).toBe(false);

	stopX11PointerTracking();
	setLinuxCursorScreenPoint(null);
	await new Promise((resolve) => setTimeout(resolve, 80));
	expect(linuxCursorScreenPoint).toBeNull();
	expect(server.isOpen).toBe(false);
});

it("lets samples go on when nobody answers", async () => {
	connect.mockImplementation(() => {
		const socket = standInX11().connect() as net.Socket;
		socket.destroy(new Error("refused"));
		return socket;
	});
	startX11PointerTracking();
	await vi.waitFor(() => expect(isLookingUp()).toBe(false));
	expect(linuxCursorScreenPoint).toBeNull();
});
