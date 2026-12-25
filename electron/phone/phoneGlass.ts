import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import type { NativeImage, WebContents } from "electron";
import type { TouchInput } from "../agentDemoScript";
import type { ScreenPoint } from "../ipc/cursor/linuxWaylandPointer";
import { SLOP_PX } from "./gestures";
import { keyEvents } from "./phoneKeys";

// The glass of a built-in phone: what it shows and what a finger does to it.
//
// A page's drop-down list needs help with both. Chromium draws it in a small
// window of its own above the page: a picture of the page doesn't have it, and
// a touch goes through it to the page below. So while a list is open, the
// picture is what the hidden window paints, list and all, a tap is a mouse's
// click and a swipe turns the list's page.

/** An opening list first paints a white sheet over the page, for less than this after the tap. */
const LIST_OPENS_MS = 350;
/** The page's answer to where its lists are, which a page that hangs never gives. */
const ANSWER_MS = 250;
const PAINT_MS = 500;
/** The world of Showrun's own scripts, which the page's scripts can't reach. */
const OWN_WORLD = 1001;

/** What is under a finger: an open list, something that opens one, or neither. */
type Under = "list" | "opener" | "page";

const whatIsUnder = ({ x, y }: ScreenPoint) => `(() => {
	if (globalThis.tappedSelect?.matches(":open") || document.querySelector("select:open")) return "list";
	const { scale, offsetLeft, offsetTop } = visualViewport;
	const at = [${x} / scale + offsetLeft, ${y} / scale + offsetTop];
	let element = document.elementFromPoint(...at);
	while (element?.shadowRoot) {
		const inner = element.shadowRoot.elementFromPoint(...at);
		if (!inner || inner === element) break;
		element = inner;
	}
	globalThis.tappedSelect = element?.closest("select");
	return globalThis.tappedSelect ? "opener" : "page";
})()`;

export function createPhoneGlass(wc: WebContents, onPaint: (image: NativeImage) => void) {
	let latest: NativeImage | null = null;
	/** While a list opens, the last picture stays. */
	let opening: Promise<void> | null = null;
	let under: Under = "page";
	let start: ScreenPoint = { x: 0, y: 0 };
	let end = start;

	wc.on("paint", (_event, _rect, image) => {
		if (opening) return;
		latest = image;
		onPaint(image);
	});

	const send = (method: string, params: object) => wc.debugger.sendCommand(method, params);

	async function lookUnder(at: ScreenPoint): Promise<Under> {
		const answer = wc
			.executeJavaScriptInIsolatedWorld(OWN_WORLD, [{ code: whatIsUnder(at) }])
			.catch(() => "page");
		return Promise.race([answer, wait(ANSWER_MS, "page" as const)]);
	}

	function mouse(type: "mouseMove" | "mouseDown" | "mouseUp") {
		wc.sendInputEvent({ type, ...start, button: "left", clickCount: 1 });
	}

	async function liftFromList() {
		const moved = end.y - start.y;
		if (Math.abs(moved) <= SLOP_PX) {
			mouse("mouseDown");
			mouse("mouseUp");
			return;
		}
		// A wheel would close the list.
		for (const event of keyEvents({ modifiers: [], key: moved < 0 ? "pagedown" : "pageup" }))
			await send("Input.dispatchKeyEvent", event);
	}

	return {
		async touch(input: TouchInput) {
			const [point] = input.touchPoints;
			if (input.type === "touchStart") {
				under = await lookUnder(point);
				start = point;
			}
			if (point) end = point;
			if (under === "list") {
				if (input.type === "touchStart") mouse("mouseMove");
				if (input.type === "touchEnd") await liftFromList();
				return;
			}
			if (input.type === "touchEnd" && under === "opener")
				opening ??= wait(LIST_OPENS_MS).then(() => {
					opening = null;
					if (!wc.isDestroyed()) wc.invalidate();
				});
			// Only touches: Input.synthesizeScrollGesture crashes Electron in a hidden window.
			await send("Input.dispatchTouchEvent", input);
		},
		/** What the phone shows now. */
		async picture(): Promise<NativeImage> {
			await opening;
			// What a new page painted last can still be empty, so this asks for a frame.
			if (!latest || (await lookUnder(end)) !== "list")
				return wc.capturePage(undefined, { stayHidden: true });
			// The first paint may have been on its way before the last touch.
			for (let paints = 0; paints < 2; paints++) {
				const painted = once(wc, "paint", { signal: AbortSignal.timeout(PAINT_MS) });
				wc.invalidate();
				await painted.catch(() => undefined);
			}
			return latest;
		},
	};
}
