import type { AgentDesktop } from "../electronDesktop";
import type { Monitor } from "../hyprlandDesktop";
import { lumaOf } from "../ocrImage";
import { runTesseract, type ScreenLine, type TesseractRunner, type TextBox } from "../screenText";
import type { ScreenNow } from "./findTarget";
import { edgesOf, resize } from "./looks";
import { cutStrip, inside, readStrip } from "./strips";
import type { GrayPicture } from "./videoPictures";

// The recorded part of the desktop as it looks right now.

export type Seen = ScreenNow & {
	picture: GrayPicture;
	/** Where it is on the desktop. Everything in `edges` and `read` counts from its top left. */
	area: TextBox;
};

export type Look = {
	desktop: Pick<AgentDesktop, "monitors" | "screenshot">;
	ocr?: TesseractRunner;
	/** Opens a screenshot. */
	decode?(image: Buffer): Promise<GrayPicture>;
};

/** Opens a picture the way Electron does. */
export async function decodeWithElectron(image: Buffer): Promise<GrayPicture> {
	const { nativeImage } = await import("electron");
	const picture = nativeImage.createFromBuffer(image);
	if (picture.isEmpty()) throw new Error("Could not open the screenshot");
	return { luma: lumaOf(picture.toBitmap()), ...picture.getSize() };
}

/** The monitor most of an area is on. */
export function monitorOf(monitors: Monitor[], area: TextBox): Monitor {
	const shared = ({ x, y, width, height }: Monitor) =>
		Math.max(0, Math.min(x + width, area.x + area.width) - Math.max(x, area.x)) *
		Math.max(0, Math.min(y + height, area.y + area.height) - Math.max(y, area.y));
	const [first] = [...monitors].sort((a, b) => shared(b) - shared(a));
	if (!first || !shared(first)) throw new Error("What was recorded isn't on any screen now");
	return first;
}

/** Whether two pictures show the same. A blinking caret doesn't count. */
export function isUnchanged(a: GrayPicture, b: GrayPicture): boolean {
	if (a.width !== b.width || a.height !== b.height) return false;
	let changed = 0;
	for (let i = 0; i < a.luma.length; i++)
		if (Math.abs(a.luma[i] - b.luma[i]) > 24 && ++changed > 80) return false;
	return true;
}

/** Reads the labels in a part of a picture, in its own pixels. Remembers what it read. */
export function readerOf(picture: GrayPicture, ocr: TesseractRunner) {
	const known = new Map<string, Promise<ScreenLine[]>>();
	return (part: TextBox = { x: 0, y: 0, ...picture }): Promise<ScreenLine[]> => {
		const { x, y, width, height } = inside(picture, part);
		if (width < 8 || height < 8) return Promise.resolve([]);
		const key = [x, y, width, height].join();
		const reading =
			known.get(key) ?? readStrip(cutStrip(picture, { x, y, width, height }), ocr);
		known.set(key, reading);
		return reading;
	};
}

export async function lookAtScreen(
	{ desktop, ocr = runTesseract, decode = decodeWithElectron }: Look,
	area: TextBox,
): Promise<Seen> {
	const monitor = monitorOf(await desktop.monitors(), area);
	// JPEG takes a fraction of the time of PNG, and is as good to read.
	const shot = await desktop.screenshot(monitor, { scale: 1, format: "jpeg", quality: 92 });
	const { width, height } = monitor;
	const whole = resize(await decode(shot), { width, height });
	const strip = cutStrip(whole, { ...area, x: area.x - monitor.x, y: area.y - monitor.y });
	const picture = { luma: strip.luma, width: strip.width, height: strip.height };
	return {
		picture,
		edges: edgesOf(picture),
		area: {
			x: monitor.x + strip.x,
			y: monitor.y + strip.y,
			width: strip.width,
			height: strip.height,
		},
		read: readerOf(picture, ocr),
	};
}
