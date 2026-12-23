import { type CaptionCue, type ClipRegion, mapTimelineTimeToSourceTime } from "../types";
import type { Context } from "./context";
import { shownNow } from "./context";
import { shownAt, sourceSpan } from "./mapClips";
import { follow } from "./mapTake";
import { eventOf, isAct } from "./matchSteps";
import { quote } from "./report";
import { clamp, lengthOf, type Span, shared } from "./spans";

// Captions keep the clock of the recording, not of the finished video.

/** Where a caption starts in the finished video, or null when it isn't shown. */
function shownFrom(cue: Span, clips: readonly ClipRegion[]): number | null {
	for (const clip of clips) {
		const part = shared(cue, sourceSpan(clip));
		if (part) return shownAt(clip, part.startMs);
	}
	return null;
}

/**
 * Moves the captions to the same steps, or together with the voice that speaks
 * them. `voiceShift` tells how much later the voice is now at a moment of the
 * old video.
 */
export function followCaptions(
	cues: readonly CaptionCue[],
	context: Context,
	voiceShift: (oldMs: number) => number | null,
): CaptionCue[] {
	const { parts, cut, oldClips, steps, notes } = context;
	const events = new Map(steps.map((step) => [step.before, step]));
	const lost: string[] = [];
	const result = cues.flatMap((cue): CaptionCue[] => {
		const wasShown = shownFrom(cue, oldClips);
		const spokenLater = wasShown === null ? null : voiceShift(wasShown);
		const during = [...events.values()].filter(({ before }) => {
			const event = eventOf(before);
			return event && event.startMs <= cue.endMs && event.endMs >= cue.startMs;
		});
		const left = during.filter(({ after }) => after);
		const [first] = left;

		/** Where a moment of the old recording is in the new one. */
		let move = (ms: number, side: "start" | "end") => follow(parts, ms, side);
		if (spokenLater !== null && wasShown !== null) {
			// The voice was put somewhere else, so its captions go there too.
			const clip = oldClips.find((each) => shared(cue, sourceSpan(each)));
			move = (ms) =>
				mapTimelineTimeToSourceTime(
					(clip ? shownAt(clip, ms) : wasShown) + spokenLater,
					cut.clips,
				);
		} else if (during.length && !left.length) {
			if (wasShown !== null) lost.push(cue.text);
			return [];
		} else if (first && left.every(({ moved }) => moved)) {
			const was = eventOf(first.before)?.startMs ?? 0;
			const is = (first.after && eventOf(first.after)?.startMs) ?? 0;
			move = (ms) => ms - was + is;
		}

		const startMs = Math.round(Math.max(0, move(cue.startMs, "start")));
		const endMs = Math.round(move(cue.endMs, "end"));
		if (endMs <= startMs || (wasShown !== null && !isShown({ startMs, endMs }, cut.clips))) {
			if (wasShown !== null) lost.push(cue.text);
			return [];
		}
		const word = <T extends Span>(item: T): T => {
			const start = clamp(Math.round(move(item.startMs, "start")), startMs, endMs);
			return {
				...item,
				startMs: start,
				endMs: clamp(Math.round(move(item.endMs, "end")), start, endMs),
			};
		};
		return [
			{
				...cue,
				startMs,
				endMs,
				...(cue.words ? { words: cue.words.map(word) } : {}),
				...(cue.alternates
					? {
							alternates: cue.alternates.map((other) => ({
								...other,
								...(other.words ? { words: other.words.map(word) } : {}),
							})),
						}
					: {}),
			},
		];
	});
	if (lost.length)
		notes.push({
			about: "caption",
			text:
				lost.length === 1
					? `The caption ${quote(lost[0])} is gone, because what it was about is.`
					: `${lost.length} captions are gone, because what they were about is: ${lost
							.slice(0, 3)
							.map((text) => quote(text, 24))
							.join(", ")}${lost.length > 3 ? " and more" : ""}.`,
			check: true,
		});
	return result;
}

const isShown = (cue: Span, clips: readonly ClipRegion[]) =>
	clips.some((clip) => {
		const part = shared(cue, sourceSpan(clip));
		return part !== null && lengthOf(part) >= 1;
	});

const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Texts that still use the old name of a button. */
export function findOldNames(
	texts: readonly { kind: "caption" | "note"; text: string; atMs: number | null }[],
	context: Context,
) {
	const { steps, notes } = context;
	const renamed = new Map<string, string>();
	for (const { before, after } of steps) {
		if (!isAct(before) || !before.label || !after?.label) continue;
		const [was, is] = [before.label.trim(), after.label.trim()];
		if (was.length > 1 && was.toLowerCase() !== is.toLowerCase()) renamed.set(was, is);
	}
	for (const [was, is] of renamed) {
		const word = new RegExp(`(?<![\\p{L}\\p{N}])${literally(was)}(?![\\p{L}\\p{N}])`, "iu");
		for (const { kind, text, atMs } of texts) {
			if (!word.test(text)) continue;
			notes.push({
				about: kind,
				text: `The ${kind} ${quote(text)} still says ${quote(was)}. The button is called ${quote(is)} now.`,
				check: true,
				...(atMs === null ? {} : { atMs }),
			});
		}
	}
}

/** Where a caption is in the new video. */
export const captionAt = (cue: Span, { cut }: Context) =>
	shownNow(cut, cue.startMs) ?? shownFrom(cue, cut.clips);
