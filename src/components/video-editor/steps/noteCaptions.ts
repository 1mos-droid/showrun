import type { AgentStep } from "../../../shared/agentSteps";
import { sourceSpan } from "../reshoot/mapClips";
import { eventOf } from "../reshoot/matchSteps";
import { lengthOf, type Span, shared } from "../reshoot/spans";
import {
	type AutoCaptionSettings,
	type CaptionCue,
	type ClipRegion,
	sortClipRegions,
} from "../types";
import { isNoteCue, noteCueId } from "./noteCue";
import { readingMs } from "./waits";

// Notes say what a step shows. As captions they tell the story of a demo that
// nobody speaks in.

/** A caption stays this long after its step happened, however short it is. */
const AFTER_MS = 800;

type Noted = AgentStep & { note: string };
/** Chapters are headings, not captions. */
const isNoted = (step: AgentStep): step is Noted => Boolean(step.note) && step.action !== "chapter";

const isShown = ({ startMs, endMs }: Span, clips: readonly ClipRegion[]) =>
	clips.map(sourceSpan).some((source) => startMs < source.endMs && endMs >= source.startMs);

/** Until when a stretch of the recording has to be shown so that a text can be read. */
function readUntil(span: Span, needMs: number, clips: readonly ClipRegion[]): number | null {
	let left = needMs;
	let end: number | null = null;
	for (const clip of clips) {
		const part = shared(span, sourceSpan(clip));
		if (!part) continue;
		const shownMs = lengthOf(part) / clip.speed;
		if (shownMs >= left) return part.startMs + left * clip.speed;
		left -= shownMs;
		end = part.endMs;
	}
	return end;
}

/**
 * A caption for every note that the video still shows, on the recording's
 * clock. It begins with its step and stays until it can be read, or until the
 * next one.
 */
export function captionsFromNotes(
	steps: readonly AgentStep[],
	clipRegions: readonly ClipRegion[],
): CaptionCue[] {
	const clips = sortClipRegions([...clipRegions]);
	const noted = steps.filter(isNoted);
	return noted.flatMap((step, index) => {
		const event = eventOf(step) ?? step;
		if (!isShown(event, clips)) return [];
		const startMs = Math.round(step.startMs);
		const limitMs = noted[index + 1]?.startMs ?? Number.POSITIVE_INFINITY;
		const readMs = readUntil({ startMs, endMs: limitMs }, readingMs(step.note), clips);
		if (readMs === null) return [];
		const endMs = Math.round(Math.max(readMs, Math.min(limitMs, event.endMs + AFTER_MS)));
		return endMs > startMs ? [{ id: noteCueId(step.id), startMs, endMs, text: step.note }] : [];
	});
}

/** A whole sentence needs more room than the few words of a speaker. */
export const noteSettings = (settings: AutoCaptionSettings): AutoCaptionSettings => ({
	...settings,
	enabled: true,
	maxRows: Math.max(2, settings.maxRows),
});

/** Whether the captions were made from notes. */
export const showNotes = (captions: readonly CaptionCue[]) => captions.some(isNoteCue);

/**
 * The captions after notes changed. Those made from notes follow them, unless
 * someone has written something else there. Null when nothing changes.
 */
export function followNotes(
	captions: readonly CaptionCue[],
	before: readonly AgentStep[],
	now: readonly AgentStep[],
	clips: readonly ClipRegion[],
): CaptionCue[] | null {
	if (!showNotes(captions)) return null;
	const noteOf = (steps: readonly AgentStep[], id: string) =>
		steps.find((step) => step.id === id)?.note;
	const made = captionsFromNotes(now, clips);
	const changed = now.filter(
		(step) => step.action !== "chapter" && step.note !== noteOf(before, step.id),
	);
	if (!changed.length) return null;
	let next = [...captions];
	for (const { id } of changed) {
		const cueId = noteCueId(id);
		const old = next.find((cue) => cue.id === cueId);
		if (old && old.text !== noteOf(before, id)) continue;
		next = next.filter((cue) => cue.id !== cueId);
		next.push(...made.filter((cue) => cue.id === cueId));
	}
	return next.sort((a, b) => a.startMs - b.startMs);
}
