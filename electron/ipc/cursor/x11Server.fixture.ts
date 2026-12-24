import { type Duplex, duplexPair } from "node:stream";

// A stand-in for an X server that knows one window and the pointer.

export const ROOT = 0x5c1;

export type StandInX11 = {
	pointer: { x: number; y: number };
	window?: { x: number; y: number; width: number; height: number };
	/** What it was asked, by the X protocol's numbers. */
	asked: number[];
	isOpen: boolean;
	/** What net.connect returns. */
	connect(): Duplex;
};

const pad = (data: Buffer) => Buffer.concat([data, Buffer.alloc(-data.length & 3)]);

function welcome() {
	const vendor = pad(Buffer.from("a stand-in"));
	const formats = Buffer.alloc(8 * 2);
	const about = Buffer.alloc(32);
	about.writeUInt16LE(10, 16);
	about.writeUInt8(1, 20);
	about.writeUInt8(2, 21);
	const screen = Buffer.alloc(40);
	screen.writeUInt32LE(ROOT, 0);
	const body = Buffer.concat([about, vendor, formats, screen]);
	const head = Buffer.from([1, 0, 11, 0, 0, 0, 0, 0]);
	head.writeUInt16LE(body.length / 4, 6);
	return Buffer.concat([head, body]);
}

export function standInX11(parts: Partial<StandInX11> = {}): StandInX11 {
	const answer = (request: Buffer) => {
		const { pointer, window } = server;
		const reply = Buffer.alloc(32);
		reply.writeUInt8(1, 0);
		reply.writeUInt32LE(ROOT, 8);
		const [opcode] = request;
		server.asked.push(opcode);
		if (opcode === 38) {
			reply.writeInt16LE(pointer.x, 16);
			reply.writeInt16LE(pointer.y, 18);
		} else if (window && opcode === 14) {
			reply.writeUInt16LE(window.width, 16);
			reply.writeUInt16LE(window.height, 18);
		} else if (window && opcode === 40) {
			reply.writeInt16LE(window.x, 12);
			reply.writeInt16LE(window.y, 14);
		} else reply.writeUInt8(0, 0);
		return reply;
	};
	const server: StandInX11 = {
		pointer: { x: 0, y: 0 },
		asked: [],
		isOpen: false,
		connect() {
			const [client, own] = duplexPair();
			server.isOpen = true;
			client.on("close", () => {
				server.isOpen = false;
			});
			let isGreeted = false;
			own.on("data", (data: Buffer) => {
				const reply = isGreeted ? answer(data) : welcome();
				isGreeted = true;
				// Answers may arrive in pieces.
				own.write(reply.subarray(0, 5));
				own.write(reply.subarray(5));
			});
			return Object.assign(client, { setTimeout: () => client });
		},
		...parts,
	};
	return server;
}
