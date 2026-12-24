import { describe, expect, it, vi } from "vitest";

vi.mock("pixi.js", () => ({
	Filter: class {
		resources: Record<string, { uniforms: Record<string, unknown> }> = {};
		constructor(options: { resources: Record<string, Record<string, { value: unknown }>> }) {
			for (const [name, group] of Object.entries(options.resources))
				this.resources[name] = {
					uniforms: Object.fromEntries(
						Object.entries(group).map(([key, { value }]) => [key, value]),
					),
				};
		}
	},
	GpuProgram: { from: () => ({}) },
	GlProgram: { from: () => ({}) },
}));

import { ZoomBlurFilter } from "./zoomBlurFilter";

const samples = (filter: ZoomBlurFilter) =>
	filter.resources.zoomBlurUniforms.uniforms.uSampleCount as number;

describe("ZoomBlurFilter", () => {
	it("takes only as many samples as the blur is long", () => {
		const filter = new ZoomBlurFilter({ maxKernelSize: 32 });
		const counts = [0.0002, 0.005, 0.01, 0.1, 1].map((strength) => {
			filter.strength = strength;
			return samples(filter);
		});
		expect(counts).toEqual([4, 11, 22, 32, 32]);
	});

	it("never takes more than it was told to", () => {
		const filter = new ZoomBlurFilter({ maxKernelSize: 3, strength: 0.5 });
		expect(samples(filter)).toBe(3);
		filter.maxKernelSize = 100;
		expect(samples(filter)).toBe(32);
		filter.maxKernelSize = 0;
		expect(filter.enabled).toBe(false);
	});

	it("is off while nothing moves", () => {
		const filter = new ZoomBlurFilter();
		expect(filter.enabled).toBe(false);
		filter.strength = 0.01;
		expect(filter.enabled).toBe(true);
		filter.strength = 0;
		expect(filter.enabled).toBe(false);
	});
});
