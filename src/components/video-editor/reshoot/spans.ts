export type Span = { startMs: number; endMs: number };

export const lengthOf = ({ startMs, endMs }: Span) => endMs - startMs;

export const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

export const clamp = (value: number, min: number, max: number) =>
	Math.max(min, Math.min(max, value));

/** The part that two spans share, or null. */
export function shared(a: Span, b: Span): Span | null {
	const startMs = Math.max(a.startMs, b.startMs);
	const endMs = Math.min(a.endMs, b.endMs);
	return endMs > startMs ? { startMs, endMs } : null;
}

/** How much of `span` the others cover, when they don't overlap each other. */
export const coveredBy = (span: Span, others: readonly Span[]) =>
	sum(
		others.map((other) => {
			const part = shared(span, other);
			return part ? lengthOf(part) : 0;
		}),
	);

/** What is left of `span` between the others. */
export function without(span: Span, others: readonly Span[]): Span[] {
	const left: Span[] = [];
	let { startMs } = span;
	for (const other of [...others].sort((a, b) => a.startMs - b.startMs)) {
		if (other.startMs > startMs)
			left.push({ startMs, endMs: Math.min(other.startMs, span.endMs) });
		startMs = Math.max(startMs, other.endMs);
		if (startMs >= span.endMs) return left;
	}
	left.push({ startMs, endMs: span.endMs });
	return left.filter((part) => lengthOf(part) > 0);
}

/** Moves `time` from its place in one span to the same place in the other. */
export function rescale(time: number, from: Span, to: Span): number {
	const length = lengthOf(from);
	if (length <= 0) return to.startMs;
	return to.startMs + ((time - from.startMs) / length) * lengthOf(to);
}
