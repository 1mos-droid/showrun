import type { AgentStep } from "../../../shared/agentSteps";
import { packClipSequence, rippleRegionAnchors, rippleRegions } from "../clipSequence";
import { planClipSplit } from "../clipSplit";
import type { EditorHistorySnapshot } from "../editorHistory";
import { shownAt, sourceSpan } from "../reshoot/mapClips";
import { eventOf, isAct } from "../reshoot/matchSteps";
import { coveredBy, lengthOf, type Span, shared, sum, without } from "../reshoot/spans";
import { type AudioRegion, type CaptionCue, type ClipRegion, sortClipRegions } from "../types";

// Waiting in a take: nobody does anything, the picture stands still and there
// is nothing to hear. Cutting that out can't be seen, so the demo of a slow app
// doesn't have to be slow.

/** What a cut changes. */
export type TimelineEdit = Pick<
	EditorHistorySnapshot,
	| "clipRegions"
	| "zoomRegions"
	| "annotationRegions"
	| "audioRegions"
	| "sourceAudioTrackSettingsByClip"
>;

/** After something happened, long enough to see what it did. */
const AFTER_MS = 900;
/** Before the next thing happens. */
const BEFORE_MS = 300;
/** How the video ends: on the result, for a moment. */
const LAST_MS = 1500;
/** A shorter cut isn't worth it. */
const SHORTEST_CUT_MS = 400;
/** A sound that ends or starts this close to an end of the video belongs to all of it. */
const AT_END_MS = 1000;

/** How long someone needs to read a text on the screen. */
export const readingMs = (text: string) => Math.max(1200, Math.round(400 + text.length * 55));

/** A text that has to stay long enough to be read, on the timeline. */
type Reading = Span & { needMs: number };

/** Music under the whole video. It just gets shorter with it. */
const isUnderAll = ({ startMs, endMs }: Span, videoEndMs: number) =>
	startMs <= AT_END_MS && endMs >= videoEndMs - AT_END_MS;

const endOf = (clips: readonly ClipRegion[]) =>
	clips.reduce((end, clip) => Math.max(end, clip.endMs), 0);

export type Waiting = {
	steps: readonly AgentStep[];
	/** When the picture stood still and nothing was heard, on the recording's clock. */
	still: readonly Span[];
};

/** The waiting time that is still in the edited video, on its timeline. */
export function findWaits(
	{ steps, still }: Waiting,
	edit: Omit<TimelineEdit, "zoomRegions" | "sourceAudioTrackSettingsByClip">,
	captions: readonly CaptionCue[] = [],
): Span[] {
	const clips = sortClipRegions(edit.clipRegions);
	const videoEndMs = endOf(clips);
	/** Where a stretch of the recording is on the timeline, once for every clip that shows it. */
	const shown = (span: Span, clip: ClipRegion): Span | null => {
		const part = shared(span, sourceSpan(clip));
		return part && { startMs: shownAt(clip, part.startMs), endMs: shownAt(clip, part.endMs) };
	};

	const acts = steps.filter(isAct).flatMap((step) => {
		const event = eventOf(step);
		return event ? [event] : [];
	});
	const reading: Reading[] = [
		...textsToRead(steps, captions).flatMap(({ text, ...span }) =>
			clips.flatMap((clip): Reading[] => {
				const part = shown(span, clip);
				return part ? [{ ...part, needMs: readingMs(text) }] : [];
			}),
		),
		...edit.annotationRegions.flatMap(({ type, content, startMs, endMs }): Reading[] =>
			type === "text" ? [{ startMs, endMs, needMs: readingMs(content) }] : [],
		),
	];
	const busy = [
		...edit.audioRegions.filter((region) => !isUnderAll(region, videoEndMs)),
		// An animation would skip a part of itself.
		...edit.annotationRegions.flatMap(({ motion, startMs }): Span[] => {
			const last = motion?.keys[motion.keys.length - 1]?.atMs;
			return motion && last !== undefined
				? [{ startMs, endMs: startMs + last / (motion.playbackRate ?? 1) }]
				: [];
		}),
	];

	const waits: Span[] = [];
	for (const clip of clips) {
		const source = sourceSpan(clip);
		// A click can be over in the same moment, and still needs to be seen.
		const done = acts
			.filter(({ startMs, endMs }) => endMs >= source.startMs && startMs <= source.endMs)
			.map(({ startMs, endMs }) => ({
				startMs: shownAt(clip, Math.max(startMs, source.startMs)),
				endMs: shownAt(clip, Math.min(endMs, source.endMs)) + 1,
			}));
		for (const part of still.flatMap((span) => shown(span, clip) ?? []))
			for (const pause of without(part, [...done, ...busy])) {
				const isLast = pause.endMs >= videoEndMs - 1;
				const wait = readable(
					{
						startMs: Math.ceil(pause.startMs + (isLast ? LAST_MS : AFTER_MS)),
						endMs: Math.floor(pause.endMs - (isLast ? 0 : BEFORE_MS)),
					},
					reading,
					waits,
				);
				if (lengthOf(wait) >= SHORTEST_CUT_MS) waits.push(wait);
			}
	}
	return waits;
}

/** Shortens a cut so that every text can still be read. */
function readable(wait: Span, texts: readonly Reading[], waits: readonly Span[]): Span {
	let { startMs } = wait;
	for (const text of texts) {
		const part = shared({ startMs, endMs: wait.endMs }, text);
		if (!part) continue;
		const spare = lengthOf(text) - text.needMs - coveredBy(text, waits);
		const tooMuch = lengthOf(part) - Math.max(0, spare);
		if (tooMuch > 0) startMs = Math.ceil(startMs + tooMuch);
	}
	return { startMs, endMs: wait.endMs };
}

/** Captions, or the notes that can become captions. */
function textsToRead(
	steps: readonly AgentStep[],
	captions: readonly CaptionCue[],
): (Span & { text: string })[] {
	if (captions.length)
		return captions.map(({ startMs, endMs, text }) => ({ startMs, endMs, text }));
	const noted = steps.filter((step) => step.note && step.action !== "chapter");
	return noted.map(({ startMs, note = "" }, index) => ({
		startMs,
		endMs: noted[index + 1]?.startMs ?? Number.POSITIVE_INFINITY,
		text: note,
	}));
}

export type Cut = {
	before: TimelineEdit;
	after: TimelineEdit;
	/** The clips from before in pieces, as they were cut, with what was taken out. */
	pieces: ClipRegion[];
	/** How much shorter the video is. */
	cutMs: number;
};

/** Takes spans out of the timeline. Everything on it moves along. */
export function cutOut(before: TimelineEdit, spans: readonly Span[]): Cut {
	const clips = sortClipRegions(before.clipRegions);
	const settings = { ...before.sourceAudioTrackSettingsByClip };
	let pieces = clips;
	/** Splits the clip at the first of these moments where that is possible. */
	const splitAt = (moments: readonly number[]) =>
		moments.find((splitMs) => {
			if (pieces.some(({ startMs, endMs }) => startMs === splitMs || endMs === splitMs))
				return true;
			const split = planClipSplit({
				clipRegions: pieces,
				splitMs,
				createId: () => `clip-${crypto.randomUUID()}`,
			});
			if (!split) return false;
			const { left, right, targetId } = split;
			if (settings[targetId]) settings[right.id] = { ...settings[targetId] };
			pieces = pieces.flatMap((clip) =>
				clip.id === targetId ? [{ ...left, id: targetId }, right] : [clip],
			);
			return true;
		});
	const cuts = spans.flatMap(({ startMs, endMs }) => {
		// At other speeds, not every moment of the video is a whole one of the recording.
		const from = splitAt([startMs, startMs + 1, startMs + 2]);
		const to = splitAt([endMs, endMs - 1, endMs - 2]);
		return from !== undefined && to !== undefined ? [{ startMs: from, endMs: to }] : [];
	});
	const isCut = (clip: ClipRegion) =>
		cuts.some(({ startMs, endMs }) => clip.startMs >= startMs && clip.endMs <= endMs);
	const kept = pieces.filter((clip) => !isCut(clip));
	if (!kept.length || kept.length === pieces.length)
		return { before, after: before, pieces: clips, cutMs: 0 };
	for (const clip of pieces) if (isCut(clip)) delete settings[clip.id];

	const clipRegions = packClipSequence(kept);
	const [oldEndMs, newEndMs] = [endOf(pieces), endOf(clipRegions)];
	return {
		before,
		pieces,
		cutMs: sum(pieces.filter(isCut).map(lengthOf)),
		after: {
			clipRegions,
			zoomRegions: rippleRegions(before.zoomRegions, pieces, clipRegions),
			annotationRegions: rippleRegions(before.annotationRegions, pieces, clipRegions),
			audioRegions: before.audioRegions.map((region) =>
				isUnderAll(region, oldEndMs)
					? { ...region, endMs: Math.max(region.startMs + 1, newEndMs) }
					: rippleRegionAnchors([region], pieces, clipRegions)[0],
			),
			sourceAudioTrackSettingsByClip: settings,
		},
	};
}

const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The timeline with what was cut out back in it, and with what was changed
 * since then. Null when the clips themselves were changed since.
 */
export function putBackCut(now: TimelineEdit, { before, after, pieces }: Cut): TimelineEdit | null {
	if (!isSame(now.clipRegions, after.clipRegions)) return null;
	function back<T extends { id: string }>(
		current: readonly T[],
		was: readonly T[],
		cut: readonly T[],
		move: (region: T) => T[],
	): T[] {
		const untouched = new Set(
			current.filter((region) => cut.some((other) => isSame(region, other))).map((r) => r.id),
		);
		const cutIds = new Set(cut.map(({ id }) => id));
		return [
			// Also what was only shown while waiting.
			...was.filter(({ id }) => untouched.has(id) || !cutIds.has(id)),
			...current.filter(({ id }) => !untouched.has(id)).flatMap(move),
		];
	}
	const inOrder = <T extends Span>(regions: T[]) => regions.sort((a, b) => a.startMs - b.startMs);
	return {
		clipRegions: before.clipRegions,
		zoomRegions: inOrder(
			back(now.zoomRegions, before.zoomRegions, after.zoomRegions, (region) =>
				rippleRegions([region], after.clipRegions, pieces),
			),
		),
		annotationRegions: back(
			now.annotationRegions,
			before.annotationRegions,
			after.annotationRegions,
			(region) => rippleRegions([region], after.clipRegions, pieces),
		),
		audioRegions: back(
			now.audioRegions,
			before.audioRegions,
			after.audioRegions,
			(region): AudioRegion[] => rippleRegionAnchors([region], after.clipRegions, pieces),
		),
		sourceAudioTrackSettingsByClip: isSame(
			now.sourceAudioTrackSettingsByClip,
			after.sourceAudioTrackSettingsByClip,
		)
			? before.sourceAudioTrackSettingsByClip
			: now.sourceAudioTrackSettingsByClip,
	};
}
