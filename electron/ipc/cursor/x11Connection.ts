import { readFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

// A small connection to the X server, for the few things Electron doesn't tell
// or gets wrong: where a window is, and where the pointer is while it rests.

const TIMEOUT_MS = 1500;
const COOKIE = "MIT-MAGIC-COOKIE-1";
/** The first byte of an answer. */
const FAILED = 0;
const REPLY = 1;

export type X11Connection = {
	/** The window behind all others, as large as the whole screen. */
	root: number;
	/** The answer to a request, or null when the server refuses it. One at a time. */
	ask(request: Buffer): Promise<Buffer | null>;
	close(): void;
};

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

const paddedLength = (length: number) => length + (-length & 3);
const padded = (data: Buffer) =>
	Buffer.concat([data, Buffer.alloc(paddedLength(data.length) - data.length)]);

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

/** The first screen's root window, from what the server says about itself. */
function rootOf(about: Buffer) {
	const vendor = paddedLength(about.readUInt16LE(16));
	const formats = about.readUInt8(21);
	return about.readUInt32LE(32 + vendor + 8 * formats);
}

/** Null without an X server on this computer, or when it doesn't let us in. */
export async function connectX11(
	env: NodeJS.ProcessEnv = process.env,
): Promise<X11Connection | null> {
	const display = /^(?:unix)?:(\d+)/.exec(env.DISPLAY ?? "")?.[1];
	if (!display) return null;
	const cookie = await readCookie(display, env);
	const socket = net.connect(`/tmp/.X11-unix/X${display}`);
	socket.setTimeout(TIMEOUT_MS);
	socket.on("timeout", () => {
		if (isWaiting) socket.destroy(new Error("The X server didn't answer"));
	});
	const chunks = socket[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
	let isWaiting = true;
	let received = Buffer.alloc(0);
	const read = async (size: number) => {
		isWaiting = true;
		while (received.length < size) {
			const { done, value } = await chunks.next();
			if (done) throw new Error("The X server hung up");
			received = Buffer.concat([received, value]);
		}
		isWaiting = false;
		const part = received.subarray(0, size);
		received = received.subarray(size);
		return part;
	};
	try {
		socket.write(greeting(cookie));
		const welcome = await read(8);
		if (welcome[0] === FAILED) throw new Error("The X server refused the connection");
		const root = rootOf(await read(4 * welcome.readUInt16LE(6)));
		return {
			root,
			async ask(request) {
				socket.write(request);
				let answer = await read(32);
				// News that the server tells everyone, for example about new keys.
				while (answer[0] > REPLY) answer = await read(32);
				if (answer[0] !== REPLY) return null;
				const rest = 4 * answer.readUInt32LE(4);
				return rest ? Buffer.concat([answer, await read(rest)]) : answer;
			},
			close: () => socket.destroy(),
		};
	} catch {
		socket.destroy();
		return null;
	}
}
