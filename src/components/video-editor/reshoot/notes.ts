import type { AgentStepBox } from "../../../shared/agentSteps";
import type { AnnotationRegion, CropRegion } from "../types";
import { type Context, hardlyMoved, type ShownStep, stepNow, stepsDuring, timeOf } from "./context";
import { follow } from "./mapTake";
import {
	around,
	bothPlaces,
	gapBetween,
	placeOf,
	shiftWith,
	toPicture,
	toRecording,
} from "./places";
import { nameOf, quote } from "./report";
import { clamp, type Span } from "./spans";

// Texts, arrows, pictures and blurs.

/** Further than this from a button, a note isn't about it. */
const BESIDE = 0.15;
/** A note can come a little before or after the click it is about. */
const AROUND_MS = 3000;
/** Blurs last this much longer, because the app can be faster or slower this time. */
const BLUR_SPARE_MS = 500;

const inBothTakes = ({ before, after }: ShownStep) => after && bothPlaces(before, after);
const onlyBefore = ({ before, after }: ShownStep) => {
	const was = after ? undefined : placeOf(before);
	return was && { was };
};

/** The step that a thing on the screen is next to, with its places. */
function stepBeside<Places extends { was: AgentStepBox }>(
	thing: AgentStepBox,
	span: Span,
	context: Context,
	placesOf: (step: ShownStep) => Places | undefined,
) {
	const near = { startMs: span.startMs - AROUND_MS, endMs: span.endMs + AROUND_MS };
	const during = new Set<ShownStep>(stepsDuring(span, context));
	return stepsDuring(near, context)
		.flatMap((step) => {
			const places = placesOf(step);
			if (!places) return [];
			const away = gapBetween(thing, places.was);
			return away <= BESIDE ? [{ step, places, away, late: during.has(step) ? 0 : 1 }] : [];
		})
		.sort((a, b) => a.away - b.away || a.late - b.late)[0];
}

/** Follows the button that a text, an arrow or a picture is next to. */
function followNote(note: AnnotationRegion, context: Context): AnnotationRegion | null {
	const { crop, notes } = context;
	const span = timeOf(note, context);
	const name =
		note.type === "text" && note.content ? `The note ${quote(note.content)}` : "A note";
	if (!span) {
		const [step] = stepsDuring(note, context);
		notes.push({
			about: "note",
			text: step
				? `${name} is gone, together with ${nameOf(step.before)}.`
				: `${name} is gone, because what it was shown on is.`,
		});
		return null;
	}
	const now = { ...note, ...span };
	// One that follows the pointer finds its place by itself.
	if (note.motion?.anchor === "cursor") return now;
	const thing = toRecording(note, crop);
	const beside = stepBeside(thing, note, context, inBothTakes)?.places;
	const gone = beside ? undefined : stepBeside(thing, note, context, onlyBefore)?.step;
	if (gone)
		notes.push({
			about: "note",
			text: `${name} was next to ${nameOf(gone.before)}, which is gone. Check whether it still fits.`,
			check: true,
			atMs: span.startMs,
		});
	const by = beside ? shiftWith(thing, beside.was, beside.is) : { x: 0, y: 0 };
	if (hardlyMoved(by)) return now;

	const moved = {
		x: note.position.x + (by.x / crop.width) * 100,
		y: note.position.y + (by.y / crop.height) * 100,
	};
	/** Inside the picture, unless it was partly outside before. */
	const inside = (value: number, size: number, before: number) =>
		clamp(value, Math.min(0, before), Math.max(100 - size, before));
	now.position = {
		x: inside(moved.x, note.size.width, note.position.x),
		y: inside(moved.y, note.size.height, note.position.y),
	};
	const pushed = Math.hypot(now.position.x - moved.x, now.position.y - moved.y) > 1;
	notes.push({
		about: "note",
		text: pushed
			? `${name} moved with its button, but there is little room left. Check that it still points at it.`
			: `${name} moved with its button.`,
		...(pushed ? { check: true as const } : {}),
		atMs: span.startMs,
	});
	return now;
}

/** What a blur covered and when, on the old video. A tracked one counts with its whole path. */
function coveredAreas(blur: AnnotationRegion, crop: CropRegion) {
	const path = (
		{ position, size }: Pick<AnnotationRegion, "position" | "size">,
		track: AnnotationRegion["maskTrack"],
		picture: CropRegion,
	) =>
		around(
			(track?.keys ?? [{ dx: 0, dy: 0, width: 1, height: 1 }]).map((key) =>
				toRecording(
					{
						position: { x: position.x + key.dx, y: position.y + key.dy },
						size: { width: size.width * key.width, height: size.height * key.height },
					},
					picture,
				),
			),
		);
	const group = blur.maskGroup;
	if (!group)
		return [
			{ startMs: blur.startMs, endMs: blur.endMs, box: path(blur, blur.maskTrack, crop) },
		];
	const onTimeline = (elapsed: number) =>
		clamp(blur.startMs + (elapsed - group.offsetMs) / group.rate, blur.startMs, blur.endMs);
	return group.areas.flatMap((area) => {
		const span = { startMs: onTimeline(area.startMs), endMs: onTimeline(area.endMs) };
		// The part of the group that was cut off isn't shown.
		if (span.endMs <= span.startMs) return [];
		return [{ ...span, box: path(area, area.maskTrack, group.scanCrop ?? crop) }];
	});
}

/**
 * Something private must never show, so a blur does too much rather than too
 * little: it stays where it was, covers the new place as well, and lasts longer.
 */
function followBlur(
	blur: AnnotationRegion,
	context: Context,
	newId: () => string,
): AnnotationRegion[] {
	const { crop, cut, notes, oldEndMs, newEndMs } = context;
	const { maskGroup, maskTrack, ...still } = blur;
	const isTracked = Boolean(maskGroup || maskTrack);
	const result: AnnotationRegion[] = [];
	const add = (span: Span, box: AgentStepBox) =>
		result.push({
			...still,
			...toPicture(box, crop),
			id: result.length ? newId() : blur.id,
			startMs: clamp(Math.round(span.startMs), 0, newEndMs - 1),
			endMs: clamp(Math.round(span.endMs), 1, newEndMs),
		});
	let elsewhere = false;
	for (const area of coveredAreas(blur, crop)) {
		const startMs = follow(cut.timeline, area.startMs, "end") - BLUR_SPARE_MS;
		const endMs = follow(cut.timeline, area.endMs, "start") + BLUR_SPARE_MS;
		const span = {
			startMs: area.startMs <= 0 ? 0 : startMs,
			endMs: area.endMs >= oldEndMs ? newEndMs : endMs,
		};
		const places = [area.box];
		const beside = stepBeside(area.box, area, context, inBothTakes)?.places;
		const by = beside && shiftWith(area.box, beside.was, beside.is);
		if (by && !hardlyMoved(by)) {
			places.push({ ...area.box, x: area.box.x + by.x, y: area.box.y + by.y });
			elsewhere = true;
		}
		const times = [span];
		// Steps that are done at another time now show it then.
		for (const step of stepsDuring(area, context)) {
			const now = step.moved ? stepNow(step, cut) : null;
			if (now !== null)
				times.push({
					startMs: now - (step.startMs - area.startMs) - BLUR_SPARE_MS,
					endMs: now + (area.endMs - step.startMs) + BLUR_SPARE_MS,
				});
		}
		for (const time of times) for (const place of places) add(time, place);
	}
	if (!result.length) return [];
	const [{ startMs }] = result;
	const why = isTracked
		? "It followed something in the old video. Now it covers the whole way."
		: elsewhere
			? "It covers the old and the new place."
			: "It is still at its old place.";
	notes.push({
		about: "blur",
		text: `Check that this blur covers what it should. ${why}`,
		check: true,
		atMs: startMs,
	});
	return result;
}

/** Moves everything that is drawn on the video. */
export function followAnnotations(
	annotations: readonly AnnotationRegion[],
	context: Context,
): AnnotationRegion[] {
	const numbers = annotations.map(({ id }) => Number(/^annotation-(\d+)$/.exec(id)?.[1] ?? 0));
	let next = Math.max(0, ...numbers) + 1;
	const newId = () => `annotation-${next++}`;
	const result = annotations.flatMap((note) =>
		note.type === "blur" ? followBlur(note, context, newId) : (followNote(note, context) ?? []),
	);
	return onFreeTracks(result, annotations.length);
}

const track = ({ trackIndex }: AnnotationRegion) => trackIndex ?? 0;

/** Copies and longer blurs would lie on top of others in the timeline. They get a row of their own. */
function onFreeTracks(annotations: AnnotationRegion[], before: number): AnnotationRegion[] {
	if (annotations.length <= 1 && before <= 1) return annotations;
	const placed: AnnotationRegion[] = [];
	const rest = annotations.filter(({ type }) => type !== "blur");
	const isFree = (span: AnnotationRegion, row: number) =>
		[...rest, ...placed].every(
			(other) =>
				track(other) !== row || other.endMs <= span.startMs || other.startMs >= span.endMs,
		);
	return annotations.map((annotation) => {
		if (annotation.type !== "blur") return annotation;
		let row = track(annotation);
		while (!isFree(annotation, row)) row++;
		const now = row === track(annotation) ? annotation : { ...annotation, trackIndex: row };
		placed.push(now);
		return now;
	});
}
