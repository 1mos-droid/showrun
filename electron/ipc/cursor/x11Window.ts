import { readFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { WindowBounds } from "../types";

// Asks the X server where a window is. xwininfo tells the same, but many
// desktops don't have it, and xdotool counts a window's frame twice.

const TIMEOUT_MS = 1500;
const COOKIE = "MIT-MAGIC-COOKIE-1";

/** The cookie that lets programs of this user in, from the contents of ~/.Xauthority. */
export function findX11Cookie(file: Buffer, display: string): Buffer | null {
	let at = 0;
	const field = () => {
		const start = at + 2;
		at = start + file.readUInt16BE(at);
		return file.subarray(start, at);
	};
	while (at + 10 <= file.length) {
		at += 2;
		field();
		const number = field().toString();
		const name = field().toString();
		const data = field();
		if (name === COOKIE && (number === display || number === "")) return data;
	}
	return null;
}

async function readCookie(display: string, env: NodeJS.ProcessEnv) {
	try {
		const file = env.XAUTHORITY || path.join(env.HOME || os.homedir(), ".Xauthority");
		return findX11Cookie(await readFile(file), display);
	} catch {
		// Not every X server asks for one.
		return null;
	}
}

const padded = (data: Buffer) => Buffer.concat([data, Buffer.alloc(-data.length & 3)]);

function greeting(cookie: Buffer | null) {
	const name = Buffer.from(cookie ? COOKIE : "");
	const data = cookie ?? Buffer.alloc(0);
	const head = Buffer.alloc(12);
	head.write("l");
	head.writeUInt16LE(11, 2);
	head.writeUInt16LE(name.length, 6);
	head.writeUInt16LE(data.length, 8);
	return Buffer.concat([head, padded(name), padded(data)]);
}

function getGeometry(window: number) {
	const request = Buffer.alloc(8);
	request.writeUInt8(14, 0);
	request.writeUInt16LE(2, 2);
	request.writeUInt32LE(window, 4);
	return request;
}

/** Where the window's top left corner is on the whole screen. */
function translateCoordinates(window: number, root: number) {
	const request = Buffer.alloc(16);
	request.writeUInt8(40, 0);
	request.writeUInt16LE(4, 2);
	request.writeUInt32LE(window, 4);
	request.writeUInt32LE(root, 8);
	return request;
}

export async function readX11WindowBounds(
	window: number,
	env: NodeJS.ProcessEnv = process.env,
): Promise<WindowBounds | null> {
	const display = /^(?:unix)?:(\d+)/.exec(env.DISPLAY ?? "")?.[1];
	if (!display) return null;
	const cookie = await readCookie(display, env);
	const socket = net.connect(`/tmp/.X11-unix/X${display}`);
	socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error("The X server didn't answer")));
	socket.write(greeting(cookie));
	const chunks = socket[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
	let received = Buffer.alloc(0);
	const read = async (size: number) => {
		while (received.length < size) {
			const { done, value } = await chunks.next();
			if (done) throw new Error("The X server hung up");
			received = Buffer.concat([received, value]);
		}
		const part = received.subarray(0, size);
		received = received.subarray(size);
		return part;
	};
	try {
		const welcome = await read(8);
		if (welcome[0] !== 1) return null;
		await read(4 * welcome.readUInt16LE(6));
		socket.write(getGeometry(window));
		const geometry = await read(32);
		if (geometry[0] !== 1) return null;
		socket.write(translateCoordinates(window, geometry.readUInt32LE(8)));
		const place = await read(32);
		if (place[0] !== 1) return null;
		return {
			x: place.readInt16LE(12),
			y: place.readInt16LE(14),
			width: geometry.readUInt16LE(16),
			height: geometry.readUInt16LE(18),
		};
	} catch {
		return null;
	} finally {
		socket.destroy();
	}
}
