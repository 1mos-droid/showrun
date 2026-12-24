import {
	type ClipRegion,
	type CursorTelemetryPoint,
	getClipSourceEndMs,
	getClipSourceStartMs,
	type ZoomDepth,
	type ZoomFocus,
	type ZoomMode,
} from "../types";
import { getCursorPressIntervals } from "../videoPlayback/cursorPress";
import { getZoomPresentationTiming, type ZoomPresentationOptions } from "./core/zoomPresentation";
import { detectInteractionCandidates, firstSampleAfter } from "./cursorInteractionCandidates";
import { buildZoomClusters, type Interaction, type TypedText } from "./zoomClusters";

export {
	DWELL_MOVE_THRESHOLD,
	detectInteractionCandidates,
	detectZoomDwellCandidates,
	MAX_DWELL_DURATION_MS,
	MIN_DWELL_DURATION_MS,
} from "./cursorInteractionCandidates";
export { CLICK_CLUSTER_MERGE_GAP_MS } from "./zoomClusters";

export interface ZoomDwellCandidate {
	centerTimeMs: number;
	focus: ZoomFocus;
	strength: number;
}

export interface CursorInteractionCandidate extends ZoomDwellCandidate {
	endTimeMs?: number;
	kind:
		| "dwell"
		| "click-like"
		| "double-click-like"
		| "text-focus-like"
		| "dropdown-open"
		| "text-selection"
		| "text-field-click";
	source: "explicit" | "heuristic";
}

export interface SuggestedZoomRegion {
	start: number;
	end: number;
	focus: ZoomFocus;
	/** Missing when the camera follows the pointer. */
	mode?: Extract<ZoomMode, "manual">;
}

export type InteractionZoomSuggestionStatus =
	| "ok"
	| "no-telemetry"
	| "no-interactions"
	| "no-slots";

export interface InteractionZoomSuggestionResult {
	status: InteractionZoomSuggestionStatus;
	suggestions: SuggestedZoomRegion[];
}

const AUTO_ZOOM_LEAD_IN_MS = 1000;
const AUTO_ZOOM_DELAY_MS = 500;
const MIN_AUTO_ZOOM_LEAD_MS = AUTO_ZOOM_LEAD_IN_MS - AUTO_ZOOM_DELAY_MS;
/** Typed text stays in view this long, so that it can be read. */
const READ_TYPED_MS = 600;

const EXPLICIT_CLICK_TYPES = new Set<NonNullable<CursorTelemetryPoint["interactionType"]>>([
	"click",
	"double-click",
	"right-click",
	"middle-click",
]);

function isExplicitClickType(
	interactionType: CursorTelemetryPoint["interactionType"],
): interactionType is NonNullable<CursorTelemetryPoint["interactionType"]> {
	return typeof interactionType === "string" && EXPLICIT_CLICK_TYPES.has(interactionType);
}

function normalizeTelemetrySample(
	sample: CursorTelemetryPoint,
	totalMs: number,
): CursorTelemetryPoint {
	return {
		timeMs: Math.max(0, Math.min(sample.timeMs, totalMs)),
		cx: Math.max(0, Math.min(sample.cx, 1)),
		cy: Math.max(0, Math.min(sample.cy, 1)),
		interactionType: sample.interactionType,
		...(sample.mouseButton ? { mouseButton: sample.mouseButton } : {}),
		cursorType: sample.cursorType,
		...(typeof sample.cursorVisible === "boolean"
			? { cursorVisible: sample.cursorVisible }
			: {}),
	};
}

function applyCursorTypeInRange(
	samples: CursorTelemetryPoint[],
	startMs: number,
	endMs: number,
	cursorType: NonNullable<CursorTelemetryPoint["cursorType"]>,
) {
	for (let i = firstSampleAfter(samples, endMs) - 1; samples[i]?.timeMs >= startMs; i--) {
		samples[i].cursorType ||= cursorType;
	}
}

export function normalizeCursorTelemetry(
	telemetry: CursorTelemetryPoint[],
	totalMs: number,
): CursorTelemetryPoint[] {
	const normalized = [...telemetry]
		.filter(
			(sample) =>
				Number.isFinite(sample.timeMs) &&
				Number.isFinite(sample.cx) &&
				Number.isFinite(sample.cy),
		)
		.sort((a, b) => a.timeMs - b.timeMs)
		.map((sample) => normalizeTelemetrySample(sample, totalMs));

	const interactions = detectInteractionCandidates(normalized, totalMs);
	for (const candidate of interactions) {
		if (candidate.kind === "text-selection") {
			applyCursorTypeInRange(
				normalized,
				candidate.centerTimeMs - 140,
				candidate.centerTimeMs + 1200,
				"text",
			);
			continue;
		}

		if (candidate.kind === "text-field-click" || candidate.kind === "text-focus-like") {
			applyCursorTypeInRange(
				normalized,
				candidate.centerTimeMs - 100,
				candidate.centerTimeMs + 900,
				"text",
			);
			continue;
		}
	}

	for (const { down: sample, up: mouseUp } of getCursorPressIntervals(normalized, totalMs)) {
		if (sample.interactionType !== "click" && sample.interactionType !== "double-click") {
			continue;
		}

		if (!mouseUp) {
			continue;
		}

		const dragDuration = mouseUp.timeMs - sample.timeMs;
		const dragDistance = Math.hypot(mouseUp.cx - sample.cx, mouseUp.cy - sample.cy);
		if (dragDuration >= 160 && dragDistance > 0.015) {
			const isTextDrag =
				Math.abs(mouseUp.cx - sample.cx) > Math.abs(mouseUp.cy - sample.cy) * 1.8;
			applyCursorTypeInRange(
				normalized,
				sample.timeMs,
				mouseUp.timeMs,
				isTextDrag ? "text" : "closed-hand",
			);
		}
	}

	return normalized;
}

export function buildInteractionZoomSuggestions(params: {
	cursorTelemetry: CursorTelemetryPoint[];
	/** Telemetry uses recording time; zoom blocks use the edited timeline. */
	clipRegions?: ClipRegion[];
	totalMs: number;
	reservedSpans?: Array<{ start: number; end: number }>;
	motion?: ZoomPresentationOptions;
	/** Text that was typed into the recording, and where. */
	typed?: readonly TypedText[];
	depth?: ZoomDepth;
}): InteractionZoomSuggestionResult {
	const { cursorTelemetry, clipRegions = [], totalMs, reservedSpans = [], motion } = params;

	if (totalMs <= 0) {
		return { status: "no-slots", suggestions: [] };
	}

	const normalizedSamples = normalizeCursorTelemetry(
		cursorTelemetry,
		clipRegions.length > 0 ? Number.MAX_SAFE_INTEGER : totalMs,
	);
	if (normalizedSamples.length === 0) {
		return { status: "no-telemetry", suggestions: [] };
	}

	if (
		normalizedSamples.length === 1 &&
		!isExplicitClickType(normalizedSamples[0].interactionType)
	) {
		return { status: "no-telemetry", suggestions: [] };
	}

	// Only use explicit click events (uiohook telemetry) – ignore dwell heuristics
	const recordingEndMs =
		clipRegions.length > 0
			? Math.max(
					normalizedSamples[normalizedSamples.length - 1].timeMs,
					...clipRegions.map(getClipSourceEndMs),
				)
			: totalMs;
	const interactions: Interaction[] = [
		...detectInteractionCandidates(normalizedSamples, recordingEndMs).filter(
			(candidate) => candidate.source === "explicit",
		),
		...(params.typed ?? []).map(({ startMs, endMs, place }) => ({
			centerTimeMs: startMs,
			endTimeMs: endMs + READ_TYPED_MS,
			focus: { cx: place.x + place.width / 2, cy: place.y + place.height / 2 },
			strength: 0,
			typedAt: place,
		})),
	];

	if (interactions.length === 0) {
		return { status: "no-interactions", suggestions: [] };
	}

	// Project each retained source interval separately. A removed click must not be
	// snapped onto a cut, and duplicated/reordered source gets its own interactions.
	const groups =
		clipRegions.length > 0
			? [...clipRegions]
					.sort((a, b) => a.startMs - b.startMs)
					.map((clip) => {
						const sourceStart = getClipSourceStartMs(clip);
						const sourceEnd = getClipSourceEndMs(clip);
						const speed =
							Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
						const candidates = interactions.flatMap((candidate) => {
							const end = candidate.endTimeMs ?? candidate.centerTimeMs;
							if (
								candidate.centerTimeMs >= sourceEnd ||
								end < sourceStart ||
								(end === sourceStart && candidate.centerTimeMs < sourceStart)
							)
								return [];
							return [
								{
									...candidate,
									centerTimeMs:
										clip.startMs +
										(Math.max(candidate.centerTimeMs, sourceStart) -
											sourceStart) /
											speed,
									endTimeMs:
										clip.startMs +
										(Math.min(end, sourceEnd) - sourceStart) / speed,
								},
							];
						});
						return {
							candidates,
							start: Math.max(0, clip.startMs),
							end: Math.min(totalMs, clip.endMs),
						};
					})
			: [{ candidates: interactions, start: 0, end: totalMs }];
	if (!groups.some(({ candidates }) => candidates.length > 0)) {
		return { status: "no-interactions", suggestions: [] };
	}

	const { entryMs, exitMs, zoomInDurationMs } = getZoomPresentationTiming(motion);
	const leadInMs = Math.max(AUTO_ZOOM_LEAD_IN_MS, entryMs);
	const blocks: Array<{ region: SuggestedZoomRegion; latestEnd: number }> = [];

	for (const group of groups) {
		const clusters = buildZoomClusters(group.candidates, params.depth).filter(
			({ firstMs, releaseMs }) =>
				!reservedSpans.some((span) => firstMs < span.end && releaseMs >= span.start),
		);
		for (const [index, cluster] of clusters.entries()) {
			const { firstMs, notBeforeMs = 0, lastClickMs, releaseMs, focus, mode } = cluster;
			// Use the preset's nominal entry duration for the pause. The block
			// separately accounts for the full spring settling time on both ramps.
			const holdUntil = Math.max(lastClickMs + zoomInDurationMs, releaseMs);
			const previous = blocks[blocks.length - 1]?.region;
			let start = Math.max(
				group.start,
				Math.floor(firstMs - leadInMs),
				notBeforeMs,
				previous?.end ?? 0,
			);
			let limit = group.end;
			for (const span of reservedSpans) {
				if (span.end <= firstMs) start = Math.max(start, span.end);
				if (span.start > releaseMs) limit = Math.min(limit, span.start);
			}

			// Give the current exit room, while leaving a lead-in for the next click.
			let end = Math.min(limit, Math.ceil(holdUntil + exitMs));
			const next = clusters[index + 1];
			if (next) {
				const nextMs = Math.max(next.firstMs - leadInMs, next.notBeforeMs ?? 0);
				end = Math.min(end, Math.max(releaseMs, Math.floor(nextMs)));
			}
			start = Math.ceil(start);
			end = Math.floor(end);
			if (end <= start) continue;
			// Keep at least half a second of anticipation where the cut allows it.
			// The first letters come right away, so the camera has to be there by then.
			const lead = mode ? AUTO_ZOOM_LEAD_IN_MS : MIN_AUTO_ZOOM_LEAD_MS;
			const leadSlack = Math.max(0, Math.floor(firstMs - start - lead));
			blocks.push({
				region: { start, end, focus, ...(mode ? { mode } : {}) },
				latestEnd: Math.min(Math.floor(limit), end + leadSlack),
			});
		}
	}

	if (blocks.length === 0) {
		return { status: "no-slots", suggestions: [] };
	}

	// Move whole blocks, last to first, so adjacent zooms can move together.
	// A cut or manual zoom limits the delay without shortening either ramp.
	blocks.sort((a, b) => a.region.start - b.region.start);
	let nextStart = totalMs;
	for (let i = blocks.length - 1; i >= 0; i--) {
		const { region, latestEnd } = blocks[i];
		const delay = Math.min(AUTO_ZOOM_DELAY_MS, Math.min(latestEnd, nextStart) - region.end);
		region.start += delay;
		region.end += delay;
		nextStart = region.start;
	}
	const suggestions = blocks.map(({ region }) => region);

	return { status: "ok", suggestions };
}
