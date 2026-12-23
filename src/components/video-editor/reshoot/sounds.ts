import type { AudioRegion } from "../types";
import type { Context } from "./context";
import { follow } from "./mapTake";
import { seconds } from "./report";
import { clamp, lengthOf, type Span, shared } from "./spans";

// Imported sound and the old take's own voice. Music just plays on. A voice is
// split where it is silent, so that every sentence stays with its step.

export type Sounds = {
	/** For regions with a voice, by id: when it speaks, on the clock of the sound file. */
	speech?: ReadonlyMap<string, readonly Span[]>;
	/** How long the sound files are, by region id. */
	fileMs?: ReadonlyMap<string, number>;
};

/** Sentences whose time changed by about the same stay in one piece. */
const SAME_SHIFT_MS = 60;
/** Nobody speaks two sentences without any pause. */
const SHORTEST_PAUSE_MS = 150;
/** Music that ended this close to the end of the video belongs to the end. */
const AT_END_MS = 100;
/** A voice later than this is noticed. */
const LATE_MS = 300;

/** What the voice did in the new video: from the old finished video, how much later it is. */
export type VoicePart = Span & { shiftMs: number };

/** A stretch of the sound file that keeps its place, relative to the video, in one piece. */
type Take = { file: Span; spoken: Span; shiftMs: number };

function splitVoice(region: AudioRegion, speech: readonly Span[], context: Context): Take[] {
	const offset = region.sourceStartMs ?? 0;
	const file = { startMs: offset, endMs: offset + lengthOf(region) };
	const spoken = speech.flatMap((span) => shared(span, file) ?? []);
	const takes: Take[] = [];
	let freeFrom = Number.NEGATIVE_INFINITY;
	for (const [index, span] of spoken.entries()) {
		const before = spoken[index - 1];
		const after = spoken[index + 1];
		const piece = {
			startMs: before ? (before.endMs + span.startMs) / 2 : file.startMs,
			endMs: after ? (span.endMs + after.startMs) / 2 : file.endMs,
		};
		const wasAt = region.startMs + span.startMs - offset;
		const wanted = follow(context.cut.timeline, wasAt, "start") - wasAt;
		const pause = before ? Math.min(SHORTEST_PAUSE_MS, span.startMs - before.endMs) : 0;
		const shiftMs = Math.max(wanted, freeFrom + pause - wasAt);
		const last = takes[takes.length - 1];
		if (last && Math.abs(shiftMs - last.shiftMs) <= SAME_SHIFT_MS) {
			last.file.endMs = piece.endMs;
			last.spoken.endMs = span.endMs;
		} else takes.push({ file: piece, spoken: { ...span }, shiftMs });
		const now = takes[takes.length - 1].shiftMs;
		freeFrom = region.startMs + span.endMs - offset + now;
	}
	return takes;
}

/** Puts sounds into the new video. Returns too how the voice moved, for its captions. */
export function followSounds(
	regions: readonly AudioRegion[],
	context: Context,
	{ speech, fileMs }: Sounds,
): { regions: AudioRegion[]; voice: VoicePart[] } {
	const { cut, notes, oldEndMs, newEndMs } = context;
	const numbers = regions.map(({ id }) => Number(/^audio-(\d+)$/.exec(id)?.[1] ?? 0));
	let next = Math.max(0, ...numbers) + 1;
	const voice: VoicePart[] = [];
	const result = regions.flatMap((region): AudioRegion[] => {
		const offset = region.sourceStartMs ?? 0;
		const takes = splitVoice(region, speech?.get(region.id) ?? [], context);
		if (takes.length) {
			const onOld = (ms: number) => region.startMs + ms - offset;
			for (const { file, shiftMs } of takes)
				voice.push({ startMs: onOld(file.startMs), endMs: onOld(file.endMs), shiftMs });
			const pieces = takes.map(({ file, spoken, shiftMs }, index) => {
				// Where two pieces came closer, some of the silence between them goes.
				const last = takes[index - 1];
				const after = takes[index + 1];
				const free = {
					startMs: last ? onOld(last.spoken.endMs) + last.shiftMs : 0,
					endMs: after ? onOld(after.spoken.startMs) + after.shiftMs : newEndMs,
				};
				const startMs = clamp(
					onOld(file.startMs) + shiftMs,
					Math.min(free.startMs, onOld(spoken.startMs) + shiftMs),
					onOld(spoken.startMs) + shiftMs,
				);
				const endMs = clamp(
					onOld(file.endMs) + shiftMs,
					onOld(spoken.endMs) + shiftMs,
					Math.max(free.endMs, onOld(spoken.endMs) + shiftMs),
				);
				return {
					startMs,
					endMs,
					sourceStartMs: offset + startMs - shiftMs - region.startMs,
				};
			});
			for (const [index, piece] of pieces.entries()) {
				const last = pieces[index - 1];
				// The silence they share is played once.
				if (last && last.endMs > piece.startMs) last.endMs = piece.startMs;
			}
			const lateMs = Math.max(
				...takes.map(({ spoken, shiftMs }) => {
					const wasAt = onOld(spoken.startMs);
					return wasAt + shiftMs - follow(cut.timeline, wasAt, "start");
				}),
			);
			if (lateMs > LATE_MS)
				notes.push({
					about: "voice",
					text: `The app is faster now, and the voice-over can't keep up. It is up to ${seconds(lateMs)} late.`,
					check: true,
					atMs: Math.round(pieces[0].startMs),
				});
			return pieces.map(
				(piece, index): AudioRegion => ({
					...region,
					id: index ? `audio-${next++}` : region.id,
					startMs: Math.round(piece.startMs),
					endMs: Math.round(piece.endMs),
					...(region.sourceStartMs === undefined && Math.round(piece.sourceStartMs) === 0
						? {}
						: { sourceStartMs: Math.max(0, Math.round(piece.sourceStartMs)) }),
				}),
			);
		}

		const startMs = Math.max(0, Math.round(follow(cut.timeline, region.startMs, "start")));
		let endMs = startMs + lengthOf(region);
		if (region.endMs <= oldEndMs + AT_END_MS) endMs = Math.min(endMs, newEndMs);
		if (Math.abs(region.endMs - oldEndMs) <= AT_END_MS && endMs < newEndMs) {
			const left = fileMs?.get(region.id);
			if (left !== undefined)
				endMs = Math.min(newEndMs, Math.max(endMs, Math.round(startMs + left - offset)));
			if (newEndMs - endMs > LATE_MS)
				notes.push({
					about: "sound",
					text: `The music ends ${seconds(newEndMs - endMs)} before the video does. It isn't any longer.`,
					check: true,
					atMs: endMs,
				});
		}
		if (endMs <= startMs) {
			notes.push({ about: "sound", text: "A sound is gone, because its place is." });
			return [];
		}
		return [{ ...region, startMs, endMs }];
	});
	return { regions: result, voice };
}
