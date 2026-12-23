import type { AgentStep } from "../../../shared/agentSteps";
import { type ClipRegion, getClipSourceEndMs, getClipSourceStartMs } from "../types";
import { eventOf, isAct, type StepMatch } from "./matchSteps";
import { clamp, coveredBy, lengthOf, type Span, shared, sum, without } from "./spans";

// Where each moment of the old take is in the new one. The steps line up, and
// what is close to a step stays that close to it. An app is never equally fast
// twice, so the difference has to go somewhere: into the part that was cut out
// between two steps, or else into a new cut, where nothing moves.

export type Take = {
	steps: readonly AgentStep[];
	durationMs: number;
	/** Where nothing moves and nobody speaks. In order, without overlaps. */
	quiet?: readonly Span[];
	/** Only its clicks are known. In between, someone may have typed or scrolled. */
	clicksOnly?: boolean;
};

export type MapPart = {
	from: Span;
	to: Span;
	/** Not in the finished video: it was cut out before, or it is only waiting. */
	cut?: true;
	/** Only in the new take. It comes after `from`, or before `beforeMs` if that isn't shown. */
	extra?: { beforeMs: number };
};

/** A new step is shown with this much before and after it. */
const ROOM_MS = 600;
/** Two of them with less than this in between are shown as one piece. */
const CLOSE_MS = 400;
/** A part that is at least this much shorter in the video than others was sped up to get over it. */
const SPED_UP = 0.75;
/** A shorter hole between two clips comes from rounding. It isn't a cut that anyone made. */
const REAL_CUT_MS = 50;

type Stretch = Span & {
	/** How much of the video it fills: 0 when cut out, 0.5 at double speed, never above 1. */
	weight: number;
};

/** The parts of the old take between two moments, by what the edit did with them. */
function stretchesOf(span: Span, clips: readonly ClipRegion[]): Stretch[] {
	const sources = clips.map((clip) => ({
		startMs: getClipSourceStartMs(clip),
		endMs: getClipSourceEndMs(clip),
		weight: Math.min(1, 1 / clip.speed),
	}));
	const edges = sources
		.flatMap(({ startMs, endMs }) => [startMs, endMs])
		.filter((ms) => ms > span.startMs && ms < span.endMs);
	const marks = [...new Set([span.startMs, ...edges, span.endMs])].sort((a, b) => a - b);
	return marks.slice(1).map((endMs, index) => {
		const startMs = marks[index];
		const weights = sources
			.filter((source) => source.startMs < endMs && source.endMs > startMs)
			.map(({ weight }) => weight);
		return { startMs, endMs, weight: Math.max(0, ...weights) };
	});
}

/** Shortens stretches until they fit: cut-out ones first, then the fastest ones, then all alike. */
function fit(stretches: readonly Stretch[], room: number): number[] {
	const lengths = stretches.map(lengthOf);
	let over = sum(lengths) - room;
	const weights = new Set(stretches.map(({ weight }) => weight));
	for (const weight of [...weights].sort((a, b) => a - b)) {
		if (over <= 0) break;
		const total = sum(lengths.filter((_, i) => stretches[i].weight === weight));
		if (total <= 0) continue;
		const kept = Math.max(0, total - over);
		for (const [i, stretch] of stretches.entries())
			if (stretch.weight === weight) lengths[i] *= kept / total;
		over -= total - kept;
	}
	return lengths;
}

/** Stretches one after the other in the new take, with their new lengths. */
function place(stretches: readonly Stretch[], lengths: readonly number[], startMs: number) {
	let next = startMs;
	return stretches.map((stretch, index): MapPart => {
		const to = { startMs: next, endMs: next + lengths[index] };
		next = to.endMs;
		return { from: { startMs: stretch.startMs, endMs: stretch.endMs }, to };
	});
}

const longest = <T extends Span>(spans: readonly T[]): T | undefined =>
	[...spans].sort((a, b) => lengthOf(b) - lengthOf(a))[0];

/** The part between two steps that the edit cut out, if any. */
const cutIn = (stretches: readonly Stretch[]) =>
	longest(stretches.filter((part) => part.weight === 0 && lengthOf(part) >= REAL_CUT_MS));

/** How long the new take has to be between two moments, so that nothing is missing in the video. */
export function neededTime(span: Span, clips: readonly ClipRegion[]): number {
	const cut = cutIn(stretchesOf(span, clips));
	return lengthOf(span) - (cut ? lengthOf(cut) : 0);
}

const hull = (spans: readonly Span[]): Span => ({
	startMs: Math.min(...spans.map(({ startMs }) => startMs)),
	endMs: Math.max(...spans.map(({ endMs }) => endMs)),
});

/** When nobody does anything, as far as the steps tell. */
const pausesIn = (take: Take, span: Span) => without(span, take.steps.filter(isAct));

/** Where to start a cut of `length` so that it is noticed least, inside `range`. */
function quietestCut(range: Span, length: number, take: Take, gap: Span): number {
	const quiet = take.quiet ?? [];
	const pauses = pausesIn(take, gap);
	const middle = (range.startMs + range.endMs) / 2;
	const inside = (ms: number) => clamp(ms, range.startMs, range.endMs);
	const places = [...quiet, ...pauses].flatMap(({ startMs, endMs }) => {
		const last = endMs - length;
		return last > startMs ? [clamp(middle, startMs, last)] : [startMs, last];
	});
	const cost = (startMs: number) => {
		const cut = { startMs, endMs: startMs + length };
		return [
			Math.round(length - coveredBy(cut, quiet)),
			Math.round(length - coveredBy(cut, pauses)),
			Math.abs(startMs - middle),
		];
	};
	return [middle, ...places]
		.map((ms) => ({ ms: inside(ms), cost: cost(inside(ms)) }))
		.sort((a, b) => a.cost[0] - b.cost[0] || a.cost[1] - b.cost[1] || a.cost[2] - b.cost[2])[0]
		.ms;
}

/** New steps with some room around them, as far as `free` allows. */
function withRoom(added: readonly AgentStep[], free: Span): Span[] {
	const shown: Span[] = [];
	for (const step of added) {
		// A wait was asked for: it is as long as it should be.
		const room = isAct(step) ? ROOM_MS : 0;
		const span = {
			startMs: clamp(step.startMs - room, free.startMs, free.endMs),
			endMs: clamp(step.endMs + room, free.startMs, free.endMs),
		};
		const last = shown[shown.length - 1];
		if (last && span.startMs - last.endMs < CLOSE_MS)
			last.endMs = Math.max(last.endMs, span.endMs);
		else if (lengthOf(span) > 0) shown.push(span);
	}
	return shown;
}

/** What is between two steps that both takes have, or between one and the edge of the take. */
type Gap = {
	from: Span;
	to: Span;
	edge?: "start" | "end";
	/** The steps at both ends, as they were in the old take. */
	before?: AgentStep;
	after?: AgentStep;
	removed: AgentStep[];
	added: AgentStep[];
};

const at = (ms: number): Span => ({ startMs: ms, endMs: ms });

/**
 * Where the old take comes apart: up to there it stays with the step before,
 * and from there on with the step after. Null when there is nothing to split,
 * because the new take has no time to spare.
 */
function splitOf(gap: Gap, inner: Span, from: Take, to: Take, clips: readonly ClipRegion[]) {
	const hole = cutIn(stretchesOf(inner, clips));
	const gone = gap.removed.flatMap((step) => shared(step, inner) ?? []);
	if (hole || gone.length) return hull([...gone, ...(hole ? [hole] : [])]);
	if (gap.added.length) {
		// The opening stays in front of the first step, and the ending behind the last one.
		if (gap.edge === "start")
			return at(clamp((gap.after?.startMs ?? 0) - ROOM_MS, inner.startMs, inner.endMs));
		if (gap.edge === "end")
			return at(clamp((gap.before?.endMs ?? 0) + ROOM_MS, inner.startMs, inner.endMs));
		const pause = longest(pausesIn(from, inner)) ?? inner;
		return at((pause.startMs + pause.endMs) / 2);
	}
	if (gap.edge === "start") return { startMs: gap.from.startMs, endMs: inner.startMs };
	if (gap.edge === "end") return { startMs: inner.endMs, endMs: gap.from.endMs };

	const over = lengthOf(gap.to) - lengthOf(gap.from);
	if (over <= 0) return null;
	const stretches = stretchesOf(gap.from, clips);
	const weights = stretches.map(({ weight }) => weight);
	const fastest = Math.min(...weights);
	const waiting =
		fastest < SPED_UP * Math.max(...weights)
			? longest(stretches.filter(({ weight }) => weight === fastest))
			: undefined;
	const { startMs, endMs } = waiting ?? gap.from;
	const shift = gap.to.startMs - gap.from.startMs;
	const range = { startMs: startMs + shift, endMs: endMs + shift };
	return at(quietestCut(range, over, to, gap.to) - shift);
}

function mapGap(gap: Gap, from: Take, to: Take, clips: readonly ClipRegion[]): MapPart[] {
	const { from: old, to: now, edge } = gap;
	const stretches = stretchesOf(old, clips);
	const isCutOut = (part?: Stretch) =>
		part?.weight === 0 && lengthOf(part) >= REAL_CUT_MS ? part : undefined;
	/** Without what was trimmed off the very start or end. */
	const inner = {
		startMs: (edge === "start" && isCutOut(stretches[0])?.endMs) || old.startMs,
		endMs: (edge === "end" && isCutOut(stretches[stretches.length - 1])?.startMs) || old.endMs,
	};
	const split = splitOf(gap, inner, from, to, clips);
	if (!split) return place(stretches, fit(stretches, lengthOf(now)), now.startMs);

	/** Parts of the new take in between that are shown too. */
	let kept: Span[] = [];
	const first = gap.added.length > 0 && edge === "start" ? inner.startMs : old.startMs;
	const last = gap.added.length > 0 && edge === "end" ? inner.endMs : old.endMs;
	const left = stretchesOf(
		{ startMs: Math.min(first, split.startMs), endMs: split.startMs },
		clips,
	);
	const right = stretchesOf({ startMs: split.endMs, endMs: Math.max(last, split.endMs) }, clips);
	const both = fit([...left, ...right], lengthOf(now));
	let [lefts, rights] = [both.slice(0, left.length), both.slice(left.length)];
	let leftAt = now.startMs;
	let rightAt = now.endMs - sum(rights);

	if (gap.added.length) {
		const { startMs, endMs } = hull(gap.added);
		lefts = fit(left, Math.max(0, startMs - now.startMs));
		rights = fit(right, Math.max(0, now.endMs - endMs));
		kept = withRoom(gap.added, {
			startMs: edge === "start" ? now.startMs : now.startMs + sum(lefts),
			endMs: edge === "end" ? now.endMs : now.endMs - sum(rights),
		});
		const [opening, ending] = [kept[0]?.startMs, kept[kept.length - 1]?.endMs];
		if (edge === "start" && opening !== undefined) {
			lefts = fit(left, opening - now.startMs);
			leftAt = opening - sum(lefts);
		}
		if (edge === "end" && ending !== undefined) {
			rights = fit(right, now.endMs - ending);
			rightAt = ending;
		} else rightAt = now.endMs - sum(rights);
	} else if (to.clicksOnly && edge !== "start" && lengthOf(split) === 0) {
		// Only what stands still is surely waiting. The rest stays.
		const waiting = { startMs: now.startMs + sum(lefts), endMs: rightAt };
		const still = longest((to.quiet ?? []).flatMap((quiet) => shared(quiet, waiting) ?? []));
		kept = without(waiting, still ? [still] : []);
	}

	const parts: MapPart[] = [];
	const leaveOut = (span: Span, startMs: number, endMs: number) => {
		if (lengthOf(span) > 0 || endMs > startMs)
			parts.push({ from: span, to: { startMs, endMs: Math.max(startMs, endMs) }, cut: true });
	};
	leaveOut({ startMs: old.startMs, endMs: Math.min(first, split.startMs) }, now.startMs, leftAt);
	parts.push(...place(left, lefts, leftAt));
	let next = leftAt + sum(lefts);
	const before = at(split.startMs);
	for (const span of kept) {
		leaveOut(before, next, span.startMs);
		parts.push({ from: before, to: span, extra: { beforeMs: split.endMs } });
		next = span.endMs;
	}
	leaveOut(split, next, rightAt);
	parts.push(...place(right, rights, Math.max(next, rightAt)));
	leaveOut(
		{ startMs: Math.max(last, split.endMs), endMs: old.endMs },
		Math.max(next, rightAt) + sum(rights),
		now.endMs,
	);
	return parts;
}

/** Maps the whole old take, in order and without gaps. */
export function mapTake(
	from: Take,
	to: Take,
	match: StepMatch,
	clips: readonly ClipRegion[],
): MapPart[] {
	const parts: MapPart[] = [];
	/** The unpaired steps of one take before each paired one, and after the last. */
	const between = (all: readonly AgentStep[], paired: AgentStep[], unpaired: AgentStep[]) => {
		const [ends, loose] = [new Set(paired), new Set(unpaired)];
		const groups: AgentStep[][] = [[]];
		for (const step of all) {
			if (ends.has(step)) groups.push([]);
			else if (loose.has(step)) groups[groups.length - 1].push(step);
		}
		return groups;
	};
	const removed = between(
		from.steps,
		match.pairs.map(({ before }) => before),
		match.removed,
	);
	const added = between(
		to.steps,
		match.pairs.map(({ after }) => after),
		match.added,
	);
	/** Inside the take, and not before what came before it. */
	const inside = ({ startMs, endMs }: Span, last: number, take: Take): Span => {
		const start = clamp(startMs, last, Math.max(last, take.durationMs));
		return { startMs: start, endMs: clamp(endMs, start, Math.max(start, take.durationMs)) };
	};

	let last = { from: 0, to: 0 };
	for (const [index, { before, after }] of match.pairs.entries()) {
		const event = {
			from: inside(eventOf(before) ?? before, last.from, from),
			to: inside(eventOf(after) ?? after, last.to, to),
		};
		parts.push(
			...mapGap(
				{
					from: { startMs: last.from, endMs: event.from.startMs },
					to: { startMs: last.to, endMs: event.to.startMs },
					edge: index === 0 ? "start" : undefined,
					before: match.pairs[index - 1]?.before,
					after: before,
					removed: removed[index],
					added: added[index],
				},
				from,
				to,
				clips,
			),
		);
		if (lengthOf(event.from) > 0) parts.push(event);
		else if (lengthOf(event.to) > 0)
			parts.push({ ...event, extra: { beforeMs: event.from.endMs } });
		last = { from: event.from.endMs, to: event.to.endMs };
	}
	const end = {
		from: { startMs: last.from, endMs: Math.max(last.from, from.durationMs) },
		to: { startMs: last.to, endMs: Math.max(last.to, to.durationMs) },
		edge: "end" as const,
		before: match.pairs[match.pairs.length - 1]?.before,
		removed: removed[match.pairs.length],
		added: added[match.pairs.length],
	};
	return [...parts, ...mapGap(end, from, to, clips)];
}

export type TimePart = { from: Span; to: Span };

/**
 * Follows a moment through parts that are in order, without gaps in `from`.
 * Where something was cut out or put in, `side` tells whether it is the start
 * or the end of something, which belongs to what comes after or before.
 */
export function follow(parts: readonly TimePart[], ms: number, side: "start" | "end") {
	const touching = parts.filter(({ from }) => from.startMs <= ms && ms <= from.endMs);
	const part = side === "start" ? touching[touching.length - 1] : touching[0];
	if (!part) {
		const first = parts[0];
		const last = parts[parts.length - 1];
		if (!first || !last) return ms;
		return ms < first.from.startMs ? first.to.startMs : last.to.endMs + ms - last.from.endMs;
	}
	const { from, to } = part;
	if (lengthOf(from) <= 0) return side === "start" ? to.endMs : to.startMs;
	return to.startMs + ((ms - from.startMs) / lengthOf(from)) * lengthOf(to);
}
