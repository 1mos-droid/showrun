import {
	BlurFilter,
	Container,
	DOMAdapter,
	Graphics,
	Sprite,
	Text,
	Texture,
	TextureSource,
} from "pixi.js";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isSamePicture, isSoftwareRenderer, SceneMemory, UnchangedFrames } from "./unchangedFrames";
import { createVideoBlurFilters } from "./videoBlurFilters";

const softwareGl = (name: string) => ({
	getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 1 }),
	getParameter: () => name,
});
const SWIFTSHADER =
	"ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)";
const texture = () => new Texture({ source: new TextureSource({ width: 10, height: 10 }) });

// Filters ask how exact the graphics card calculates.
beforeAll(() => {
	const gl = { getShaderPrecisionFormat: () => ({ precision: 23 }), getExtension: () => null };
	DOMAdapter.set({
		...DOMAdapter.get(),
		createCanvas: () => ({ getContext: () => gl }) as never,
	});
});

describe("isSoftwareRenderer", () => {
	it.each([
		[SWIFTSHADER, true],
		["ANGLE (Mesa, llvmpipe (LLVM 19.1.7, 256 bits), OpenGL 4.5)", true],
		["ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11)", true],
		["ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11)", false],
		["ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)", false],
	])("knows %s", (name, isSoftware) => {
		expect(isSoftwareRenderer({ renderer: { gl: softwareGl(name) } } as never)).toBe(
			isSoftware,
		);
	});

	it("takes nothing for granted", () => {
		expect(isSoftwareRenderer({ renderer: {} } as never)).toBe(false);
	});
});

describe("isSamePicture", () => {
	const before = Uint8Array.from([10, 100, 250]);
	it("sees through the noise of a recording", () => {
		expect(isSamePicture(before, Uint8Array.from([16, 94, 250]))).toBe(true);
		expect(isSamePicture(before, Uint8Array.from([10, 107, 250]))).toBe(false);
		expect(isSamePicture(before, Uint8Array.from([10, 100]))).toBe(false);
	});
});

describe("SceneMemory", () => {
	let stage: Container;
	let sprite: Sprite;
	let shape: Graphics;
	let memory: SceneMemory;
	beforeEach(() => {
		stage = new Container();
		sprite = new Sprite(texture());
		shape = new Graphics().rect(0, 0, 10, 10).fill("red");
		stage.addChild(sprite, shape);
		// It was drawn once.
		shape.context.dirty = false;
		memory = new SceneMemory();
		memory.isSame(stage);
	});

	it("knows a scene again", () => {
		expect(memory.isSame(stage)).toBe(true);
	});

	it.each<[string, () => void]>([
		["a move", () => sprite.position.set(3, 0)],
		["another size", () => stage.scale.set(1.01)],
		["a turn", () => sprite.pivot.set(1, 1)],
		["fading", () => Object.assign(sprite, { alpha: 0.5 })],
		["hiding", () => Object.assign(sprite, { visible: false })],
		["another picture", () => Object.assign(sprite, { texture: texture() })],
		["new contents of the same picture", () => sprite.texture.source.emit("update")],
		["another shape", () => shape.clear().rect(0, 0, 20, 20).fill("red")],
		["something new", () => stage.addChild(new Sprite(texture()))],
		["something gone", () => stage.removeChild(shape)],
		["another order", () => stage.addChild(sprite)],
		["a blur", () => Object.assign(sprite, { filters: [new BlurFilter({ strength: 3 })] })],
	])("sees %s", (_, change) => {
		change();
		expect(memory.isSame(stage)).toBe(false);
		expect(memory.isSame(stage)).toBe(true);
	});

	it("doesn't care about what is hidden, or smaller than a pixel", () => {
		sprite.visible = false;
		memory.isSame(stage);
		sprite.position.set(50, 50);
		shape.position.set(0.001, 0);
		expect(memory.isSame(stage)).toBe(true);
	});

	it("sees many small moves that add up", () => {
		const changes = Array.from({ length: 100 }, (_, index) => {
			sprite.x = index / 250;
			return memory.isSame(stage);
		});
		expect(changes.filter((isSame) => !isSame).length).toBeGreaterThan(10);
	});

	it("sees the blur of a moving camera change", () => {
		const { zoom, motion } = createVideoBlurFilters();
		sprite.filters = [motion, zoom];
		memory.isSame(stage);
		expect(memory.isSame(stage)).toBe(true);
		motion.velocity = { x: 20, y: 0 };
		expect(memory.isSame(stage)).toBe(false);
		zoom.strength = 0.5;
		expect(memory.isSame(stage)).toBe(false);
		expect(memory.isSame(stage)).toBe(true);
	});

	it("never says so for something it can't compare", () => {
		stage.addChild(new Text());
		expect(memory.isSame(stage)).toBe(false);
		expect(memory.isSame(stage)).toBe(false);
	});
});

describe("UnchangedFrames", () => {
	const frame = (...pixels: number[]) =>
		({
			allocationSize: () => pixels.length,
			copyTo: async (into: Uint8Array) => into.set(pixels),
		}) as unknown as VideoFrame;

	function setUp(name = SWIFTSHADER) {
		const stage = new Container();
		const video = texture();
		stage.addChild(new Sprite(video));
		const app = { stage, render: vi.fn(), renderer: { gl: softwareGl(name) } };
		const frames = new UnchangedFrames();
		frames.startFor(app as never);
		return {
			app,
			frames,
			async show(shown: VideoFrame, blurs = "") {
				if (!(await frames.isShown(shown, blurs))) video.source.emit("update");
				if (!frames.isDrawn(stage, blurs)) app.render();
				return frames.isRepeat;
			},
		};
	}

	it("draws only what changed", async () => {
		const { app, show } = setUp();
		expect(await show(frame(1, 1))).toBe(false);
		expect(await show(frame(2, 1))).toBe(true);
		expect(await show(frame(50, 1))).toBe(false);
		expect(await show(frame(50, 1))).toBe(true);
		expect(app.render).toHaveBeenCalledTimes(2);
	});

	it("compares with what is shown, so that slow changes aren't lost", async () => {
		const { show } = setUp();
		const repeats = [];
		for (let value = 0; value < 21; value++) repeats.push(await show(frame(value)));
		expect(repeats.flatMap((isRepeat, index) => (isRepeat ? [] : [index]))).toEqual([0, 7, 14]);
	});

	it("draws everything again from time to time", async () => {
		const { app, show } = setUp();
		for (let index = 0; index < 400; index++) await show(frame(1));
		expect(app.render).toHaveBeenCalledTimes(3);
	});

	it("draws the same again when someone needs a new drawing", async () => {
		const { frames, show } = setUp();
		await show(frame(1));
		expect(await show(frame(1))).toBe(true);
		frames.drawNext();
		expect(await show(frame(1))).toBe(false);
		expect(await show(frame(1))).toBe(true);
	});

	it("draws again when a blur comes, moves or goes", async () => {
		const { show } = setUp();
		await show(frame(1));
		const repeats = [];
		for (const blurs of ["here", "here", "there", "there", "", ""])
			repeats.push(await show(frame(1), blurs));
		expect(repeats).toEqual([false, true, false, true, false, true]);
	});

	it("draws a gap in the recording once", () => {
		const { app, frames } = setUp();
		expect([1, 2, 3].map(() => frames.isDrawn(app.stage))).toEqual([false, true, true]);
	});

	it("leaves everything as it was with a graphics card", async () => {
		const { app, show } = setUp("ANGLE (Apple, ANGLE Metal Renderer: Apple M2)");
		expect(await show(frame(1))).toBeUndefined();
		expect(await show(frame(1))).toBeUndefined();
		expect(app.render).toHaveBeenCalledTimes(2);
	});

	it("draws every frame when their pixels can't be read", async () => {
		const { app, show } = setUp();
		const closed = {
			allocationSize: () => {
				throw new Error("closed");
			},
		} as unknown as VideoFrame;
		await show(closed);
		await show(closed);
		expect(app.render).toHaveBeenCalledTimes(2);
	});
});
