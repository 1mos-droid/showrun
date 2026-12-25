import { setTimeout as sleep } from "node:timers/promises";
import { setLinuxCursorScreenPoint } from "../state";
import { beginLookup, endLookup } from "./lookups";
import { connectX11 } from "./x11Connection";

// Where the pointer is on X11, from the X server itself. Electron only knows
// where one of its own windows last saw it, and the global hook tells nothing
// until the pointer moves.

type Point = { x: number; y: number };

/** Live mode shows the pointer while it moves, so its place has to be a fresh one. */
const ASK_EVERY_MS = 16;

function queryPointer(root: number) {
	const request = Buffer.alloc(8);
	request.writeUInt8(38, 0);
	request.writeUInt16LE(2, 2);
	request.writeUInt32LE(root, 4);
	return request;
}

/** Tells the pointer's place in X11 pixels again and again, until the signal ends it. */
export async function followX11Pointer(
	onPoint: (point: Point) => void,
	signal: AbortSignal,
	env: NodeJS.ProcessEnv = process.env,
) {
	const x11 = await connectX11(env);
	if (!x11) return;
	signal.addEventListener("abort", x11.close, { once: true });
	try {
		while (!signal.aborted) {
			const answer = await x11.ask(queryPointer(x11.root));
			if (!answer || signal.aborted) return;
			onPoint({ x: answer.readInt16LE(16), y: answer.readInt16LE(18) });
			await sleep(ASK_EVERY_MS, undefined, { signal });
		}
	} catch {
		// Stopped, or the X server hung up.
	} finally {
		x11.close();
	}
}

let tracking: AbortController | undefined;

export function startX11PointerTracking() {
	stopX11PointerTracking();
	const current = new AbortController();
	tracking = current;
	beginLookup("pointer");
	void followX11Pointer((point) => {
		setLinuxCursorScreenPoint({ ...point, space: "x11-root", updatedAt: Date.now() });
		endLookup("pointer");
	}, current.signal).finally(() => {
		if (tracking === current) endLookup("pointer");
	});
}

export function stopX11PointerTracking() {
	tracking?.abort();
	tracking = undefined;
	endLookup("pointer");
}
