import { type Application, BlurFilter, type Container, type Filter } from "pixi.js";
import { MotionBlurFilter } from "./motionBlurFilter";
import { ZoomBlurFilter } from "./zoomBlurFilter";

// Without a graphics card, drawing a frame takes far longer than anything else
// in an export. In a recording of an app most frames look like the one before,
// so those are not drawn again. A graphics card draws faster than this looks.

/**
 * A still screen isn't still in a recording: compression changes its pixels a
 * little all the time. In real recordings that is up to 6 of 255, and what
 * moves changes by more than 16. Nobody sees a difference this small.
 */
const NOISE = 6;
/** Every five seconds or so everything is drawn anyway, so that nothing can stay wrong. */
const MOST_REPEATS = 150;

export function isSoftwareRenderer(app: Pick<Application, "renderer">): boolean {
	const gl = (app.renderer as { gl?: WebGL2RenderingContext }).gl;
	const names = gl?.getExtension?.("WEBGL_debug_renderer_info");
	const name = gl && names ? String(gl.getParameter(names.UNMASKED_RENDERER_WEBGL)) : "";
	return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
}

/** Whether nothing in the picture changed by more than noise. */
export function isSamePicture(before: Uint8Array, now: Uint8Array): boolean {
	if (before.length !== now.length) return false;
	for (let index = 0; index < now.length; index++) {
		const difference = now[index] - before[index];
		if (difference > NOISE || difference < -NOISE) return false;
	}
	return true;
}

/** A camera comes to rest in steps that are far smaller than a pixel. */
const near = (value: number, steps: number) => Math.round(value * steps);
const inPixels = (value: number) => near(value, 50);
const asFactor = (value: number) => near(value, 1e5);

type Changing = { uid: number; on(event: string, listener: () => void): unknown };

/** Everything that decides how a scene looks, as a list that can be compared. */
export class SceneMemory {
	private last: unknown[] | null = null;
	private readonly changes = new WeakMap<Changing, { count: number }>();

	/** Whether the scene still looks like when this last said that it doesn't. */
	isSame(stage: Container): boolean {
		const now: unknown[] = [];
		const isKnown = this.describe(stage, now);
		const { last } = this;
		if (
			isKnown &&
			last?.length === now.length &&
			now.every((value, index) => Object.is(value, last[index]))
		)
			return true;
		this.last = isKnown ? now : null;
		return false;
	}

	/** Which contents something has: its own number, and how often they changed. */
	private version(source: Changing): [number, number] {
		let seen = this.changes.get(source);
		if (!seen) {
			const changes = { count: 0 };
			for (const event of ["update", "resize", "change", "styleChange"])
				source.on(event, () => {
					changes.count++;
				});
			this.changes.set(source, changes);
			seen = changes;
		}
		return [source.uid, seen.count];
	}

	/** False for something that can't be compared. */
	private describe(node: Container, into: unknown[]): boolean {
		if (!node.visible || !node.renderable || node.alpha <= 0) {
			into.push(node.uid, "hidden");
			return true;
		}
		const { position, scale, pivot, skew } = node;
		into.push(node.uid, near(node.alpha, 500), asFactor(node.rotation));
		into.push(node.tint, node.blendMode, node.zIndex);
		for (const { x, y } of [position, pivot]) into.push(inPixels(x), inPixels(y));
		for (const { x, y } of [scale, skew]) into.push(asFactor(x), asFactor(y));
		into.push((node.mask as Container | null)?.uid);
		for (const filter of (node.filters ?? []) as Filter[])
			if (!describeFilter(filter, into)) return false;
		const drawn = node as Container & {
			renderPipeId?: string;
			texture?: { uid: number; source: Changing };
			anchor?: { x: number; y: number };
			context?: Changing;
		};
		switch (drawn.renderPipeId) {
			case undefined:
				break;
			case "sprite":
				if (!drawn.texture) return false;
				into.push(drawn.texture.uid, ...this.version(drawn.texture.source));
				into.push(drawn.anchor?.x, drawn.anchor?.y);
				break;
			case "graphics":
				if (!drawn.context) return false;
				into.push(...this.version(drawn.context));
				break;
			default:
				return false;
		}
		into.push(node.children.length);
		return node.children.every((child) => this.describe(child, into));
	}
}

function describeFilter(filter: Filter, into: unknown[]): boolean {
	into.push(filter.enabled);
	if (!filter.enabled) return true;
	if (filter instanceof MotionBlurFilter)
		into.push(filter.velocity.x, filter.velocity.y, filter.offset, filter.kernelSize);
	else if (filter instanceof ZoomBlurFilter)
		into.push(filter.center.x, filter.center.y, filter.strength);
	else if (filter instanceof BlurFilter) into.push(filter.strengthX, filter.strengthY);
	else return false;
	return true;
}

/** Decides for each frame of an export whether it has to be drawn. */
export class UnchangedFrames {
	/** Whether the last frame looks like the one before it. Undefined when nobody looks. */
	isRepeat: boolean | undefined;
	private isOn = false;
	private repeats = 0;
	private blurs = "";
	private drawnBlurs = "";
	private shownFrame: VideoFrame | undefined;
	private shown: Uint8Array = new Uint8Array();
	private next: Uint8Array = new Uint8Array();
	private readonly scene = new SceneMemory();

	startFor(app: Pick<Application, "renderer">) {
		this.isOn = isSoftwareRenderer(app);
	}

	/** Someone needs a picture that has just been drawn, whether it looks new or not. */
	drawNext() {
		this.repeats = MOST_REPEATS;
	}

	/**
	 * Whether the picture of the recording that is shown already looks like this one,
	 * with the blurs in the same places.
	 */
	async isShown(frame: VideoFrame, blurs: string): Promise<boolean> {
		// In a live picture the pointer moves on over the same frame.
		if (frame === this.shownFrame && blurs === this.blurs) return true;
		this.shownFrame = frame;
		if (!this.isOn) {
			this.blurs = blurs;
			return false;
		}
		try {
			const size = frame.allocationSize();
			if (this.next.length !== size) this.next = new Uint8Array(size);
			await frame.copyTo(this.next);
		} catch {
			// A frame that only a graphics card can read.
			this.isOn = false;
			this.blurs = blurs;
			return false;
		}
		const isShown =
			this.repeats < MOST_REPEATS &&
			this.blurs === blurs &&
			isSamePicture(this.shown, this.next);
		if (isShown) return true;
		[this.shown, this.next] = [this.next, this.shown];
		this.blurs = blurs;
		return false;
	}

	/** Whether the last drawing still shows how the scene looks. If not, it has to be drawn now. */
	isDrawn(stage: Container, blurs = ""): boolean {
		if (!this.isOn) {
			this.isRepeat = undefined;
			return false;
		}
		const isSame = this.scene.isSame(stage) && this.drawnBlurs === blurs;
		this.isRepeat = isSame && this.repeats < MOST_REPEATS;
		this.repeats = this.isRepeat ? this.repeats + 1 : 0;
		this.drawnBlurs = blurs;
		return this.isRepeat;
	}
}
