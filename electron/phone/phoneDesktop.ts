import { setTimeout as wait } from "node:timers/promises";
import type { Chord } from "../../src/shared/keyChord";
import { parseChord } from "../../src/shared/keyChord";
import type { AgentDesktop } from "../agent/electronDesktop";
import { dragPath, GLIDE_FRAME_MS, glidePath, letterMs } from "../agent/handPace";
import type { DesktopWindow, Monitor, MouseButton } from "../agent/hyprlandDesktop";
import type { TouchInput } from "../agentDemoScript";
import type { ScreenPoint } from "../ipc/cursor/linuxWaylandPointer";
import type { PhoneDevice } from "./devices";
import { BETWEEN_STROKES_MS, NOTCH_PX, REST_BEFORE_LIFT_MS, swipeStrokes } from "./gestures";

// A built-in phone as a desktop for agents. Its one screen is the phone's, in
// the page's points. The pointer is a finger: it moves above the glass
// without touching it, a click is a tap, a right click a long press, a drag
// keeps the finger down, and the wheel swipes the page.

/** The phone's screen as agents name it. */
export const PHONE_SCREEN = "phone";
/** How long a tap holds the glass. */
export const TAP_MS = 82;
/** Between the taps of a double tap. */
export const BETWEEN_TAPS_MS = 120;
/** A press this long opens what a right click would. */
export const LONG_PRESS_MS = 650;

/** A picture of the phone's screen, as Electron's images are. */
export type PhonePicture = {
	isEmpty(): boolean;
	resize(size: { width: number; height: number; quality?: "best" }): {
		toPNG(): Buffer;
		toJPEG(quality: number): Buffer;
	};
};

/** What the phone's page takes, so that tests can stand in for Electron. */
export type PhoneScreen = {
	touch(input: TouchInput): Promise<void>;
	capture(): Promise<PhonePicture>;
	/** Puts letters in the focused field, as the phone's keyboard does. */
	insertText(text: string): Promise<void>;
	key(chord: Chord): Promise<void>;
};

/** Where the finger is, and whether it touches, for the recording. */
export type FingerEvent = { at: ScreenPoint; kind: "move" | "click" | "mouseup" };

export class PhoneDesktop implements AgentDesktop {
	readonly name: string;
	readonly sourcePicker = "showrun" as const;
	private finger: ScreenPoint;

	constructor(
		readonly phone: PhoneDevice,
		private readonly screen: PhoneScreen,
		private readonly onFinger: (event: FingerEvent) => void = () => undefined,
		private readonly sleep: (ms: number) => Promise<unknown> = wait,
	) {
		this.name = `the "${phone.name}" phone`;
		// Where a thumb rests, lower down the screen.
		this.finger = { x: Math.round(phone.width * 0.5), y: Math.round(phone.height * 0.72) };
	}

	private get area() {
		return { x: 0, y: 0, width: this.phone.width, height: this.phone.height };
	}

	private inside({ x, y }: ScreenPoint): ScreenPoint {
		return {
			x: Math.min(this.phone.width - 1, Math.max(0, Math.round(x))),
			y: Math.min(this.phone.height - 1, Math.max(0, Math.round(y))),
		};
	}

	private place(at: ScreenPoint, kind: FingerEvent["kind"] = "move") {
		this.finger = at;
		this.onFinger({ at, kind });
	}

	async monitors(): Promise<Monitor[]> {
		return [{ name: PHONE_SCREEN, id: 0, focused: true, ...this.area, imageScale: 1 }];
	}

	async monitor(name?: string): Promise<Monitor> {
		if (name && name !== PHONE_SCREEN)
			throw new Error(`The phone has one screen, called "${PHONE_SCREEN}".`);
		const [screen] = await this.monitors();
		return screen;
	}

	async windows(): Promise<DesktopWindow[]> {
		return [];
	}

	async cursor(): Promise<ScreenPoint> {
		return this.finger;
	}

	async screenshot(
		monitor: Monitor,
		{
			scale = monitor.imageScale,
			format = "png",
			quality = 70,
		}: { scale?: number; format?: "png" | "jpeg"; quality?: number } = {},
	): Promise<Buffer> {
		const picture = await this.screen.capture();
		if (picture.isEmpty()) throw new Error("The phone's screen is still empty.");
		const image = picture.resize({
			width: Math.max(1, Math.round(this.phone.width * scale)),
			height: Math.max(1, Math.round(this.phone.height * scale)),
			quality: "best",
		});
		return format === "jpeg" ? image.toJPEG(quality) : image.toPNG();
	}

	async moveTo(target: ScreenPoint) {
		for (const point of glidePath(this.finger, this.inside(target), [this.area])) {
			this.place(point);
			await this.sleep(GLIDE_FRAME_MS);
		}
	}

	private async down(at: ScreenPoint, quiet = false) {
		await this.screen.touch({ type: "touchStart", touchPoints: [at] });
		this.place(at, quiet ? "move" : "click");
	}

	private async up(at: ScreenPoint, quiet = false) {
		await this.screen.touch({ type: "touchEnd", touchPoints: [] });
		this.place(at, quiet ? "move" : "mouseup");
	}

	async click(button: MouseButton, count: number) {
		const at = this.finger;
		if (button !== "left") {
			await this.down(at);
			await this.sleep(LONG_PRESS_MS);
			await this.up(at);
			return;
		}
		for (let tap = 0; tap < count; tap++) {
			if (tap > 0) await this.sleep(BETWEEN_TAPS_MS);
			await this.down(at);
			await this.sleep(TAP_MS);
			await this.up(at);
		}
	}

	/** Moves a finger that is down, frame by frame. */
	private async hold(points: ScreenPoint[]) {
		for (const point of points) {
			await this.screen.touch({ type: "touchMove", touchPoints: [point] });
			this.place(point);
			await this.sleep(GLIDE_FRAME_MS);
		}
	}

	async drag(from: ScreenPoint, to: ScreenPoint) {
		const [start, end] = [this.inside(from), this.inside(to)];
		await this.moveTo(start);
		await this.down(start);
		try {
			await this.sleep(80);
			await this.hold(dragPath(start, end).map((point) => this.inside(point)));
			await this.sleep(80);
		} finally {
			await this.up(this.finger);
		}
	}

	/** Wheel notches, positive dy down: the finger swipes the page that far. */
	async scroll(dx: number, dy: number) {
		const strokes = swipeStrokes(dx * NOTCH_PX, dy * NOTCH_PX, this.phone);
		for (const [index, { from, to, ms }] of strokes.entries()) {
			if (index > 0) await this.sleep(BETWEEN_STROKES_MS);
			await this.moveTo(from);
			// A swipe's press and lift aren't taps, so no zoom follows them.
			await this.down(from, true);
			try {
				const frames = Math.max(1, Math.round(ms / GLIDE_FRAME_MS));
				await this.hold(
					Array.from({ length: frames }, (_, frame) => {
						const part = (frame + 1) / frames;
						return this.inside({
							x: from.x + (to.x - from.x) * part,
							y: from.y + (to.y - from.y) * part,
						});
					}),
				);
				await this.sleep(REST_BEFORE_LIFT_MS);
			} finally {
				await this.up(this.finger, true);
			}
		}
	}

	async typeText(text: string) {
		const pause = letterMs(text);
		for (const [index, letter] of [...text.replace(/\r\n/g, "\n")].entries()) {
			if (index > 0) await this.sleep(pause);
			if (letter === "\n") await this.screen.key({ modifiers: [], key: "enter" });
			else await this.screen.insertText(letter);
		}
	}

	async pressKeys(chord: string) {
		await this.screen.key(parseChord(chord));
	}

	async focusWindow(): Promise<void> {
		throw new Error("The phone shows one page and has no windows to focus.");
	}
}
