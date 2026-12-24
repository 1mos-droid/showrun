import type { WindowBounds } from "../types";
import { connectX11 } from "./x11Connection";

// Asks the X server where a window is. xwininfo tells the same, but many
// desktops don't have it, and xdotool counts a window's frame twice.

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
	const x11 = await connectX11(env);
	if (!x11) return null;
	try {
		const geometry = await x11.ask(getGeometry(window));
		if (!geometry) return null;
		const place = await x11.ask(translateCoordinates(window, geometry.readUInt32LE(8)));
		if (!place) return null;
		return {
			x: place.readInt16LE(12),
			y: place.readInt16LE(14),
			width: geometry.readUInt16LE(16),
			height: geometry.readUInt16LE(18),
		};
	} catch {
		return null;
	} finally {
		x11.close();
	}
}
