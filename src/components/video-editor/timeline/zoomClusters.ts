import type { AgentStep, AgentStepBox } from "../../../shared/agentSteps";
import { around, centerOf, placeOf } from "../reshoot/places";
import {
	DEFAULT_AUTO_ZOOM_DEPTH,
	ZOOM_DEPTH_SCALES,
	type ZoomFocus,
	type ZoomMode,
} from "../types";

// Which clicks and which typing share one zoom. The camera follows the pointer.
// Typed text can show up somewhere else, like in a dialog that a click opened.
// Then the camera goes there and stays until something happens out of its view.

/** Text that was typed, in recording time, and where it showed up. */
export type TypedText = { startMs: number; endMs: number; place: AgentStepBox };

/** What was typed in a take, as far as it is known where. */
export const typedTexts = (steps: readonly AgentStep[]): TypedText[] =>
	steps.flatMap((step) => {
		const place = placeOf(step);
		return step.action === "type" && place
			? [{ startMs: step.startMs, endMs: step.endMs, place }]
			: [];
	});

/** Something a zoom shows: a click, or typing with its place. */
export type Interaction = {
	centerTimeMs: number;
	endTimeMs?: number;
	focus: ZoomFocus;
	strength: number;
	typedAt?: AgentStepBox;
};

export type ZoomCluster = {
	firstMs: number;
	/** Before this, the camera shows the whole picture. */
	notBeforeMs?: number;
	/** The last click. The camera stays long enough to see it. */
	lastClickMs: number;
	releaseMs: number;
	focus: ZoomFocus;
	/** Missing when the camera follows the pointer. */
	mode?: Extract<ZoomMode, "manual">;
};

/** Max gap between interactions before they are split into separate zoom clusters. */
export const CLICK_CLUSTER_MERGE_GAP_MS = 2500;
/** What is this close to the edge of the view can't be seen well, as a share of the view. */
const EDGE = 0.08;
/** The camera needs this long to show one place well and then another. */
const TWO_PLACES_MS = 1500;
/** And this long to go back to the whole picture. */
const ZOOM_OUT_MS = 2000;

type Draft = ZoomCluster & {
	strength: number;
	isOneClick: boolean;
	/** Where the pointer is. */
	pointer?: ZoomFocus;
	/** Around everything that it shows. */
	shown: AgentStepBox;
};

/** Groups what happens close together. Several clicks are shown at the strongest one. */
export function buildZoomClusters(
	interactions: readonly Interaction[],
	depth = DEFAULT_AUTO_ZOOM_DEPTH,
): ZoomCluster[] {
	/** How much of the recording can be seen well at once. */
	const view = (1 - 2 * EDGE) / ZOOM_DEPTH_SCALES[depth];
	const fits = ({ width, height }: AgentStepBox) => width <= view && height <= view;
	/** Of a wide text, the beginning. */
	const placeIn = ({ focus, typedAt }: Interaction): AgentStepBox =>
		typedAt
			? {
					...typedAt,
					width: Math.min(view, typedAt.width),
					height: Math.min(view, typedAt.height),
				}
			: { x: focus.cx, y: focus.cy, width: 0, height: 0 };
	const lookAt = (box: AgentStepBox): Pick<Draft, "mode" | "focus" | "shown"> => {
		const { x, y } = centerOf(box);
		return { mode: "manual", focus: { cx: x, cy: y }, shown: box };
	};
	/** Whether the camera shows a place while it is at the pointer. */
	const sees = (pointer: ZoomFocus | undefined, place: AgentStepBox) =>
		pointer !== undefined &&
		place.x >= pointer.cx - view / 2 &&
		place.y >= pointer.cy - view / 2 &&
		place.x + place.width <= pointer.cx + view / 2 &&
		place.y + place.height <= pointer.cy + view / 2;

	const clusters: Draft[] = [];
	for (const interaction of [...interactions].sort((a, b) => a.centerTimeMs - b.centerTimeMs)) {
		const {
			centerTimeMs: startMs,
			endTimeMs = startMs,
			focus,
			strength,
			typedAt,
		} = interaction;
		const place = placeIn(interaction);
		const cluster = clusters[clusters.length - 1];
		const isClose = cluster && startMs - cluster.releaseMs <= CLICK_CLUSTER_MERGE_GAP_MS;
		const together = cluster && around([cluster.shown, place]);
		const joins =
			isClose &&
			(cluster.mode || typedAt
				? fits(together) || (!cluster.mode && sees(cluster.pointer, place))
				: true);
		if (!joins) {
			// A click that opens a dialog, which is typed into right away: the click is
			// seen in the whole picture, then the camera goes to the dialog.
			const before = clusters[clusters.length - 2];
			const isHurried =
				typedAt &&
				cluster?.isOneClick &&
				startMs - cluster.releaseMs < TWO_PLACES_MS &&
				(!before || cluster.firstMs - before.releaseMs >= ZOOM_OUT_MS);
			if (isHurried) clusters.pop();
			clusters.push({
				firstMs: startMs,
				...(isHurried ? { notBeforeMs: cluster.releaseMs } : {}),
				isOneClick: !typedAt,
				lastClickMs: startMs,
				releaseMs: endTimeMs,
				strength,
				...(typedAt ? lookAt(place) : { focus, shown: place, pointer: focus }),
			});
			continue;
		}
		cluster.isOneClick = false;
		cluster.releaseMs = Math.max(cluster.releaseMs, endTimeMs);
		if (!typedAt) cluster.lastClickMs = startMs;
		if (cluster.mode || (typedAt && !sees(cluster.pointer, place)))
			Object.assign(cluster, lookAt(together));
		else {
			cluster.shown = together;
			if (!typedAt) {
				cluster.pointer = focus;
				if (strength > cluster.strength) Object.assign(cluster, { strength, focus });
			}
		}
	}
	return clusters.map(({ firstMs, notBeforeMs, lastClickMs, releaseMs, focus, mode }) => ({
		firstMs,
		...(notBeforeMs === undefined ? {} : { notBeforeMs }),
		lastClickMs,
		releaseMs,
		focus,
		...(mode ? { mode } : {}),
	}));
}
