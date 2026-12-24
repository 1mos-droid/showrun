import { describe, expect, it } from "vitest";
import type { AgentStep } from "../../../shared/agentSteps";
import type { CursorTelemetryPoint } from "../types";
import { buildZoomClusters, type Interaction, type TypedText, typedTexts } from "./zoomClusters";
import { buildInteractionZoomSuggestions } from "./zoomSuggestionUtils";

const click = (centerTimeMs: number, cx: number, cy: number, strength = 1000): Interaction => ({
	centerTimeMs,
	endTimeMs: centerTimeMs + 60,
	focus: { cx, cy },
	strength,
});
const typing = (centerTimeMs: number, x: number, y: number, more = {}): Interaction => ({
	centerTimeMs,
	endTimeMs: centerTimeMs + 500,
	focus: { cx: x, cy: y },
	strength: 0,
	typedAt: { x, y, width: 0.08, height: 0.03, ...more },
});

describe("what one zoom shows", () => {
	it("follows the pointer from click to click, as long as they are close together", () => {
		expect(
			buildZoomClusters([
				click(5000, 0.9, 0.9, 1500),
				click(1000, 0.1, 0.1),
				click(3000, 0.8, 0.8, 2000),
				click(9000, 0.5, 0.5),
			]),
		).toEqual([
			{ firstMs: 1000, lastClickMs: 5000, releaseMs: 5060, focus: { cx: 0.8, cy: 0.8 } },
			{ firstMs: 9000, lastClickMs: 9000, releaseMs: 9060, focus: { cx: 0.5, cy: 0.5 } },
		]);
	});

	it("stays at a clicked field until the text is there", () => {
		expect(buildZoomClusters([click(1000, 0.55, 0.05), typing(1700, 0.52, 0.04)])).toEqual([
			{ firstMs: 1000, lastClickMs: 1000, releaseMs: 2200, focus: { cx: 0.55, cy: 0.05 } },
		]);
	});

	it("goes to a dialog that a click opened, and stays there for its button", () => {
		const clusters = buildZoomClusters([
			click(2400, 0.9, 0.06),
			typing(4100, 0.32, 0.47),
			click(6100, 0.64, 0.58),
			click(7000, 0.95, 0.06),
		]);
		expect(clusters).toMatchObject([
			{ firstMs: 2400, releaseMs: 2460, focus: { cx: 0.9, cy: 0.06 } },
			{ firstMs: 4100, lastClickMs: 6100, releaseMs: 6160, mode: "manual" },
			{ firstMs: 7000, focus: { cx: 0.95, cy: 0.06 } },
		]);
		expect(clusters[1].focus.cx).toBeCloseTo(0.48);
		expect(clusters[1].focus.cy).toBeCloseTo(0.525);
		expect(clusters[0].mode ?? clusters[2].mode).toBeUndefined();
	});

	it("shows a click in the whole picture when typing somewhere else follows at once", () => {
		const hurried = [click(2400, 0.9, 0.06), typing(3100, 0.32, 0.47)];
		const field = { firstMs: 3100, notBeforeMs: 2460, mode: "manual" };
		expect(buildZoomClusters(hurried)).toMatchObject([field]);
		// There must be time to zoom out before that click.
		const early = typing(300, 0.32, 0.9);
		expect(buildZoomClusters([early, ...hurried])).toHaveLength(3);
		const late = hurried.map((one) => ({
			...one,
			centerTimeMs: one.centerTimeMs + 3000,
			endTimeMs: (one.endTimeMs ?? 0) + 3000,
		}));
		expect(buildZoomClusters([early, ...late])).toMatchObject([{ firstMs: 300 }, {}]);
		// Several clicks deserve their zoom.
		expect(buildZoomClusters([click(1500, 0.9, 0.06), ...hurried])).toHaveLength(2);
	});

	it("shows a click and the typing at once when both fit", () => {
		const [cluster, ...others] = buildZoomClusters([
			click(1000, 0.7, 0.3),
			typing(1700, 0.35, 0.3),
		]);
		expect(others).toEqual([]);
		expect(cluster).toMatchObject({ firstMs: 1000, releaseMs: 2200, mode: "manual" });
		expect(cluster.focus.cx).toBeCloseTo(0.525);
	});

	it("looks at the beginning of a wide text, and sees less when it is closer", () => {
		const [wide] = buildZoomClusters([typing(1000, 0.1, 0.5, { width: 0.9 })]);
		expect(wide.focus.cx).toBeCloseTo(0.1 + 0.84 / 1.8 / 2);
		const both = [click(1000, 0.7, 0.3), typing(2800, 0.35, 0.3)];
		expect(buildZoomClusters(both)).toHaveLength(1);
		expect(buildZoomClusters(both, 5)).toHaveLength(2);
	});
});

describe("automatic zooms on typed text", () => {
	const sample = (
		timeMs: number,
		cx: number,
		cy: number,
		interactionType: CursorTelemetryPoint["interactionType"] = "move",
	): CursorTelemetryPoint => ({ timeMs, cx, cy, interactionType });
	const cursorTelemetry = [
		sample(0, 0.5, 0.5),
		sample(2400, 0.9, 0.06, "click"),
		sample(2460, 0.9, 0.06, "mouseup"),
		sample(5100, 0.64, 0.58, "click"),
		sample(5160, 0.64, 0.58, "mouseup"),
		sample(12_000, 0.64, 0.58),
	];
	const typed: TypedText[] = [
		{ startMs: 3100, endMs: 3550, place: { x: 0.32, y: 0.47, width: 0.07, height: 0.03 } },
	];
	const suggest = (more: object) =>
		buildInteractionZoomSuggestions({ cursorTelemetry, totalMs: 12_000, ...more }).suggestions;

	it("shows the click first, then the field before the first letters", () => {
		expect(suggest({})).toHaveLength(2);
		const [field, ...others] = suggest({ typed });
		expect(others).toEqual([]);
		expect(field.mode).toBe("manual");
		expect(field.start).toBe(2460);
		expect(field.end).toBeGreaterThan(5700);
	});

	it("pans from the button to the field when there is time for both", () => {
		const [button, field, ...others] = suggest({
			typed: [{ ...typed[0], startMs: 4100, endMs: 4550 }],
		});
		expect(others).toEqual([]);
		expect(button).toMatchObject({ focus: { cx: 0.9, cy: 0.06 } });
		// Zooms that touch are joined by a pan.
		expect(field).toMatchObject({ mode: "manual", start: button.end });
		expect(field.start).toBeGreaterThan(2460);
		expect(field.start).toBeLessThanOrEqual(3100);
	});

	it("leaves typing out that was cut", () => {
		const clip = (id: string, startMs: number, sourceStartMs: number, sourceEndMs: number) => ({
			id,
			startMs,
			endMs: startMs + sourceEndMs - sourceStartMs,
			sourceStartMs,
			sourceEndMs,
			speed: 1,
		});
		const clipRegions = [clip("a", 0, 0, 2900), clip("b", 2900, 4600, 12_000)];
		const zooms = suggest({ typed, clipRegions, totalMs: 10_300 });
		expect(zooms.every(({ mode }) => mode === undefined)).toBe(true);
	});

	it("knows where text was typed in a take", () => {
		const place = { x: 0.1, y: 0.2, width: 0.3, height: 0.04 };
		const steps: AgentStep[] = [
			{ id: "a", action: "type", startMs: 1, endMs: 2, typedAt: place },
			{ id: "b", action: "type", startMs: 3, endMs: 4, at: { cx: 0.5, cy: 0.6 } },
			{ id: "c", action: "type", startMs: 5, endMs: 6 },
			{ id: "d", action: "click", startMs: 7, endMs: 8, box: place },
		];
		expect(typedTexts(steps)).toEqual([
			{ startMs: 1, endMs: 2, place },
			{ startMs: 3, endMs: 4, place: { x: 0.5, y: 0.6, width: 0, height: 0 } },
		]);
	});
});
