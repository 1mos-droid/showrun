import type { AgentStep } from "../../../shared/agentSteps";
import { shownAt, sourceSpan } from "../reshoot/mapClips";
import { shared } from "../reshoot/spans";
import { type ClipRegion, getTimelineDurationMs } from "../types";
import { formatClock } from "./clock";

/** A named part of the finished video. */
export type Chapter = { id: string; title: string; startMs: number; endMs: number };

/**
 * The chapters as the finished video shows them. The first one begins with the
 * video, and those that were cut out are left out.
 */
export function chaptersOf(steps: readonly AgentStep[], clips: readonly ClipRegion[]): Chapter[] {
	const marks = steps.filter(({ action, note }) => action === "chapter" && note);
	const chapters = marks.flatMap(({ id, note = "", startMs }, index) => {
		const span = { startMs, endMs: marks[index + 1]?.startMs ?? Number.POSITIVE_INFINITY };
		const starts = clips.flatMap((clip) => {
			const part = shared(span, sourceSpan(clip));
			return part ? [shownAt(clip, part.startMs)] : [];
		});
		return starts.length ? [{ id, title: note, startMs: Math.round(Math.min(...starts)) }] : [];
	});
	chapters.sort((a, b) => a.startMs - b.startMs);
	const videoEndMs = getTimelineDurationMs([...clips], 0);
	return chapters.map((chapter, index) => ({
		...chapter,
		startMs: index ? chapter.startMs : 0,
		endMs: chapters[index + 1]?.startMs ?? videoEndMs,
	}));
}

/** The chapters as video sites and descriptions take them. */
export const listChapters = (chapters: readonly Chapter[]) =>
	chapters.map(({ title, startMs }) => `${formatClock(startMs)} ${title}`).join("\n");
