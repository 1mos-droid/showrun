import { describe, expect, it, vi } from "vitest";
import { readCanvasBottomUp } from "./rawFrameReadback";

function scratchCanvas(data: Uint8ClampedArray) {
	const sizes: string[] = [];
	const context = {
		setTransform: vi.fn(),
		drawImage: vi.fn(),
		getImageData: vi.fn(() => ({ data })),
		globalCompositeOperation: "source-over",
		imageSmoothingEnabled: true,
	};
	let width = 0;
	let height = 0;
	const canvas = {
		get width() {
			return width;
		},
		set width(value) {
			sizes.push(`width ${value}`);
			width = value;
		},
		get height() {
			return height;
		},
		set height(value) {
			sizes.push(`height ${value}`);
			height = value;
		},
		getContext: vi.fn(() => context),
	};
	return { canvas: canvas as unknown as HTMLCanvasElement, context, sizes };
}

describe("raw frame readback", () => {
	it("reads the WebGL drawing buffer directly and restores Pixi's framebuffer", () => {
		const bindings: unknown[] = [];
		const pixiFramebuffer = { name: "pixi" };
		const gl = {
			READ_FRAMEBUFFER: 1,
			READ_FRAMEBUFFER_BINDING: 2,
			RGBA: 3,
			UNSIGNED_BYTE: 4,
			getParameter: vi.fn(() => pixiFramebuffer),
			bindFramebuffer: vi.fn((_target: number, buffer: unknown) => bindings.push(buffer)),
			readPixels: vi.fn((...args: unknown[]) => {
				expect(bindings).toEqual([null]);
				(args[6] as Uint8Array).set([9, 8, 7, 255]);
			}),
		};
		const source = {
			width: 2,
			height: 1,
			getContext: (type: string) => type === "webgl2" && gl,
		};
		const getScratch = vi.fn();

		const bytes = readCanvasBottomUp(source as unknown as HTMLCanvasElement, getScratch);

		expect(gl.readPixels).toHaveBeenCalledWith(0, 0, 2, 1, 3, 4, bytes);
		expect(bytes).toEqual(new Uint8Array([9, 8, 7, 255, 0, 0, 0, 0]));
		expect(bindings).toEqual([null, pixiFramebuffer]);
		expect(getScratch).not.toHaveBeenCalled();
	});

	it("draws other canvases upside down, without copying the pixels or resizing again", () => {
		const data = new Uint8ClampedArray(2 * 3 * 4).fill(5);
		const { canvas, context, sizes } = scratchCanvas(data);
		const source = {
			width: 2,
			height: 3,
			getContext: () => null,
		} as unknown as HTMLCanvasElement;

		const first = readCanvasBottomUp(source, () => canvas);
		readCanvasBottomUp(source, () => canvas);

		expect(canvas.getContext).toHaveBeenCalledWith("2d", {
			willReadFrequently: true,
			alpha: false,
		});
		expect(context.setTransform).toHaveBeenCalledWith(1, 0, 0, -1, 0, 3);
		expect(context.drawImage).toHaveBeenCalledWith(source, 0, 0);
		// A translucent frame must replace the previous one, not blend with it.
		expect(context.globalCompositeOperation).toBe("copy");
		expect(first.buffer).toBe(data.buffer);
		expect(first).toHaveLength(24);
		expect(sizes).toEqual(["width 2", "height 3"]);
	});

	it("reports a missing 2D context instead of sending an empty frame", () => {
		const source = {
			width: 1,
			height: 1,
			getContext: () => null,
		} as unknown as HTMLCanvasElement;
		expect(() => readCanvasBottomUp(source, () => source)).toThrow(
			"Canvas readback is unavailable",
		);
	});
});
