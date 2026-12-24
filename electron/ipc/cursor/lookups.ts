/**
 * What a recording asks the system for when it starts. Until the first answer,
 * the pointer would be saved in a wrong place, so nothing is saved.
 */
type Lookup = "pointer" | "window";

/** Some systems never answer. Then the recorder goes on with what it has. */
const MAX_LOOKUP_MS = 1000;

const lookups = new Map<Lookup, number>();

export function beginLookup(lookup: Lookup) {
	lookups.set(lookup, Date.now() + MAX_LOOKUP_MS);
}

export function endLookup(lookup: Lookup) {
	lookups.delete(lookup);
}

export function isLookingUp() {
	const now = Date.now();
	return [...lookups.values()].some((until) => now < until);
}
