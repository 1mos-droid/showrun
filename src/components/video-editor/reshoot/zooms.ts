import { ZOOM_DEPTH_SCALES, type ZoomRegion } from "../types";
import { getZoomFocusSpace } from "../videoPlayback/focusUtils";
import { type Context, hardlyMoved, type ShownStep, stepsDuring, timeOf } from "./context";
import { bothPlaces, centerOf } from "./places";
import { nameOf } from "./report";
import { clamp, type Span } from "./spans";

/** The click that a zoom prepares, or that opened what it shows, can be this far outside it. */
const AROUND_MS = 1500;

/** Steps with a place in both takes: those during the zoom, or else right around it. */
function placedSteps(zoom: Span, context: Context) {
	const places = (steps: readonly ShownStep[]) =>
		steps.flatMap((step) => {
			const both = step.after && bothPlaces(step.before, step.after);
			return both ? [{ step, was: centerOf(both.was), is: centerOf(both.is) }] : [];
		});
	const during = places(stepsDuring(zoom, context));
	const around = { startMs: zoom.startMs - AROUND_MS, endMs: zoom.endMs + AROUND_MS };
	return during.length ? during : places(stepsDuring(around, context));
}

/** Zooms stay on their steps, and look where the button is now. */
export function followZooms(zooms: readonly ZoomRegion[], context: Context): ZoomRegion[] {
	const { crop, notes } = context;
	const result: ZoomRegion[] = [];
	let redirected = 0;
	for (const zoom of zooms) {
		const span = timeOf(zoom, context);
		if (!span) {
			const [step] = stepsDuring(zoom, context);
			notes.push({
				about: "zoom",
				text: step
					? `A zoom is gone, together with ${nameOf(step.before)}.`
					: "A zoom is gone, because what it showed is.",
			});
			continue;
		}
		const inPicture = getZoomFocusSpace(zoom) === "viewport";
		const focus = inPicture
			? { x: crop.x + zoom.focus.cx * crop.width, y: crop.y + zoom.focus.cy * crop.height }
			: { x: zoom.focus.cx, y: zoom.focus.cy };
		const reach = 0.5 / ZOOM_DEPTH_SCALES[zoom.depth];
		const sees = (place: { x: number; y: number }, from: { x: number; y: number }) =>
			Math.abs(place.x - from.x) <= reach * crop.width &&
			Math.abs(place.y - from.y) <= reach * crop.height;
		const away = (place: { x: number; y: number }) =>
			Math.hypot(place.x - focus.x, place.y - focus.y);
		const seen = placedSteps(zoom, context).filter(({ was }) => sees(was, focus));
		const target = [...seen].sort((a, b) => away(a.was) - away(b.was))[0];
		const by = target
			? { x: target.is.x - target.was.x, y: target.is.y - target.was.y }
			: { x: 0, y: 0 };
		const now = { ...zoom, ...span };
		if (!hardlyMoved(by)) {
			redirected++;
			now.focus = inPicture
				? {
						cx: clamp(zoom.focus.cx + by.x / crop.width, 0, 1),
						cy: clamp(zoom.focus.cy + by.y / crop.height, 0, 1),
					}
				: {
						cx: clamp(zoom.focus.cx + by.x, 0, 1),
						cy: clamp(zoom.focus.cy + by.y, 0, 1),
					};
		}
		const center = { x: focus.x + by.x, y: focus.y + by.y };
		// An automatic zoom follows the pointer by itself.
		const lost = seen.find(({ is }) => zoom.mode === "manual" && !sees(is, center));
		if (lost)
			notes.push({
				about: "zoom",
				text: `This zoom no longer shows ${nameOf(lost.step.after ?? lost.step.before)}: the places it covered moved apart.`,
				check: true,
				atMs: span.startMs,
			});
		result.push(now);
	}
	if (redirected)
		notes.push({
			about: "zoom",
			text:
				redirected === 1
					? "A zoom moved with its button."
					: `${redirected} zooms moved with their buttons.`,
		});
	return overlap(result) && !overlap(zooms) ? separate(result) : result;
}

const inOrder = (zooms: readonly ZoomRegion[]) => [...zooms].sort((a, b) => a.startMs - b.startMs);

const overlap = (zooms: readonly ZoomRegion[]) =>
	inOrder(zooms).some((zoom, index, all) => index > 0 && zoom.startMs < all[index - 1].endMs);

/** Two zooms can't be on at the same time. A step that changed places can bring that about. */
function separate(zooms: readonly ZoomRegion[]): ZoomRegion[] {
	const result: ZoomRegion[] = [];
	for (const zoom of inOrder(zooms)) {
		const last = result[result.length - 1];
		if (!last || zoom.startMs >= last.endMs) result.push(zoom);
		else if (zoom.startMs > last.startMs) {
			last.endMs = zoom.startMs;
			result.push(zoom);
		} else if (zoom.endMs > last.endMs) result.push({ ...zoom, startMs: last.endMs });
	}
	return result;
}
