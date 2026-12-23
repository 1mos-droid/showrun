import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebcamEdgeFeather } from "./webcamEdgeFeather";

let blurs = 0;

/** Counts drawing done through a blur filter, the expensive part of the soft edge. */
function createCanvas() {
	const saved: string[] = [];
	const paint = () => {
		if (context.filter.startsWith("blur")) blurs++;
	};
	const context = {
		filter: "none",
		save: () => saved.push(context.filter),
		restore: () => {
			context.filter = saved.pop() ?? "none";
		},
		fill: paint,
		drawImage: paint,
		clearRect: () => {},
		translate: vi.fn(),
		scale: vi.fn(),
		beginPath: () => {},
		moveTo: () => {},
		lineTo: () => {},
		arcTo: () => {},
		closePath: () => {},
	};
	return { width: 0, height: 0, context, getContext: () => context };
}

const pose = { x: 20, y: 20, width: 200, height: 200, radius: 40, shape: "rectangle" as const };
const smaller = { x: 24, y: 24, width: 196, height: 196, radius: 39, shape: "rectangle" as const };

beforeEach(() => {
	blurs = 0;
	vi.stubGlobal("document", { createElement: createCanvas });
});
afterEach(() => vi.unstubAllGlobals());

describe("soft webcam edge", () => {
	function setup() {
		const canvas = { ...createCanvas(), width: 240, height: 240 };
		const feather = new WebcamEdgeFeather();
		const apply = (contour: Parameters<WebcamEdgeFeather["apply"]>[1], reuse?: boolean) => {
			blurs = 0;
			feather.apply(canvas as unknown as HTMLCanvasElement, contour, 16, reuse);
			return blurs;
		};
		return { canvas, feather, apply };
	}

	it("only blurs the new camera picture while the camera stays still", () => {
		const { canvas, apply } = setup();
		expect(apply(pose)).toBe(3);
		expect(apply({ ...pose })).toBe(1);
		expect(apply(smaller)).toBe(3);
		canvas.width = 280;
		expect(apply(smaller)).toBe(3);
	});

	it("reuses the blurs of the first pose for the rest of a motion-blurred frame", () => {
		const { canvas, apply } = setup();
		expect(apply(pose)).toBe(3);
		canvas.context.scale.mockClear();
		expect(apply(smaller, true)).toBe(0);
		// The border keeps to the smaller pose instead of staying where it was drawn.
		expect(canvas.context.scale).toHaveBeenCalledWith(196 / 200, 196 / 200);
	});

	it("draws everything again after its canvases were released", () => {
		const { feather, apply } = setup();
		apply(pose);
		feather.destroy();
		expect(apply(pose, true)).toBe(3);
	});
});
