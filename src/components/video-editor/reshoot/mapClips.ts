import { withSourceEnd } from "../clipSpanChange";
import { type ClipRegion, getClipSourceEndMs, getClipSourceStartMs } from "../types";
import type { MapPart, TimePart } from "./mapTake";
import { clamp, lengthOf, rescale, type Span, shared } from "./spans";

// The old cut, made again from the new take: every clip shows the same steps,
// in the same order and at the same speed.

export type NewCut = {
	clips: ClipRegion[];
	/** From the old finished video to the new one. */
	timeline: TimePart[];
	/** The old clip that each new one comes from, by id. */
	origins: Map<string, string>;
};

/** Pieces closer together than this are the same footage, going on. */
const TOUCHING_MS = 0.5;

/** A part of an old clip in the finished video, and what the new take has for it. */
type Piece = { from: Span; to: Span | null };

export const sourceSpan = (clip: ClipRegion): Span => ({
	startMs: getClipSourceStartMs(clip),
	endMs: getClipSourceEndMs(clip),
});

/** When a moment of a clip's footage is shown in the finished video. */
export const shownAt = (clip: ClipRegion, sourceMs: number) =>
	clip.startMs + (sourceMs - getClipSourceStartMs(clip)) / clip.speed;

/** Whether footage shows something that happens, be it only a moment. */
export const shows = (source: Span, event: Span) =>
	event.startMs < source.endMs &&
	(lengthOf(event) > 0 ? event.endMs > source.startMs : event.startMs >= source.startMs);

/** When the finished video shows a part of the recording for the first time, or null. */
export function firstShown(span: Span, clips: readonly ClipRegion[]): Span | null {
	for (const clip of clips) {
		const source = sourceSpan(clip);
		if (!shows(source, span)) continue;
		return {
			startMs: shownAt(clip, Math.max(span.startMs, source.startMs)),
			endMs: shownAt(clip, Math.min(span.endMs, source.endMs)),
		};
	}
	return null;
}

/** The clip that shows what only the new take has: the one it comes after, or else before. */
function ownerOf(part: MapPart, clips: readonly ClipRegion[]) {
	const { startMs } = part.from;
	const beforeMs = part.extra?.beforeMs ?? startMs;
	const find = (test: (source: Span) => boolean) => clips.find((clip) => test(sourceSpan(clip)));
	return (
		find((source) => source.startMs < startMs && source.endMs >= startMs) ??
		find((source) => source.startMs <= beforeMs && source.endMs > beforeMs)
	);
}

function piecesOf(
	clip: ClipRegion,
	parts: readonly MapPart[],
	owners: ReadonlyMap<MapPart, ClipRegion | undefined>,
): Piece[] {
	const source = sourceSpan(clip);
	// From its start to its end, although both are rounded.
	const shown = (ms: number) =>
		rescale(clamp(ms, source.startMs, source.endMs), source, {
			startMs: clip.startMs,
			endMs: clip.endMs,
		});
	return parts.flatMap((part): Piece[] => {
		if (part.extra) {
			if (owners.get(part) !== clip) return [];
			const ms = shown(part.from.startMs);
			return [{ from: { startMs: ms, endMs: ms }, to: part.to }];
		}
		const own = shared(part.from, source);
		if (!own) return [];
		const from = { startMs: shown(own.startMs), endMs: shown(own.endMs) };
		if (part.cut) return [{ from, to: null }];
		const to = {
			startMs: rescale(own.startMs, part.from, part.to),
			endMs: rescale(own.endMs, part.from, part.to),
		};
		return [{ from, to: lengthOf(to) > 0 ? to : null }];
	});
}

/** Makes the clips again. The old ones have to be in order, without gaps on the timeline. */
export function mapClips(clips: readonly ClipRegion[], parts: readonly MapPart[]): NewCut {
	const owners = new Map(
		parts.filter(({ extra }) => extra).map((part) => [part, ownerOf(part, clips)]),
	);
	const numbers = clips.map(({ id }) => Number(/^clip-(\d+)$/.exec(id)?.[1] ?? 0));
	let nextNumber = Math.max(0, ...numbers) + 1;
	const cut: NewCut = { clips: [], timeline: [], origins: new Map() };
	let timelineMs = 0;

	for (const clip of clips) {
		const pieces = piecesOf(clip, parts, owners);
		let first = true;
		for (let index = 0; index < pieces.length; ) {
			// As much footage as goes on without a cut becomes one clip.
			const run: Piece[] = [pieces[index++]];
			let end = run[0].to?.endMs;
			while (index < pieces.length) {
				const { to } = pieces[index];
				if (to && end !== undefined && Math.abs(to.startMs - end) > TOUCHING_MS) break;
				run.push(pieces[index++]);
				end = to?.endMs ?? end;
			}
			const shown = run.flatMap(({ to }) => to ?? []);
			const startMs = Math.round(shown[0]?.startMs ?? 0);
			const endMs = Math.round(shown[shown.length - 1]?.endMs ?? 0);
			const start = timelineMs;
			if (endMs > startMs) {
				const length = Math.max(1, Math.round((endMs - startMs) / clip.speed));
				const id = first ? clip.id : `clip-${nextNumber++}`;
				const {
					// These describe the old recording.
					sourceMinMs: _min,
					sourceMaxMs: _max,
					sourceStartMs: explicit,
					...rest
				} = clip;
				const next: ClipRegion = {
					...rest,
					id,
					startMs: start,
					endMs: start + length,
					...(explicit !== undefined || startMs !== start
						? { sourceStartMs: startMs }
						: {}),
				};
				cut.clips.push(withSourceEnd(next, endMs));
				cut.origins.set(id, clip.id);
				timelineMs += length;
				first = false;
			}
			let last = start;
			const footage = { startMs, endMs };
			const shownNow = (ms: number) =>
				rescale(clamp(ms, startMs, endMs), footage, {
					startMs: start,
					endMs: timelineMs,
				});
			for (const { from, to } of run) {
				const now = to
					? { startMs: shownNow(to.startMs), endMs: shownNow(to.endMs) }
					: { startMs: last, endMs: last };
				cut.timeline.push({ from, to: now });
				last = now.endMs;
			}
		}
	}
	return cut;
}
