import { useEffect, useState } from "react";
import { areUnread, lacksTypedPlace } from "@/shared/agentSteps";
import type { TakeSteps } from "./useTakeSteps";

/** Zooms don't wait longer than this. They then follow the pointer only. */
const PATIENCE_MS = 15_000;

/**
 * Looks up where text was typed in a new recording, for its automatic zooms.
 * Tells whether they can be made now.
 */
export function useTypedPlaces(
	{ file, isLoaded, read }: TakeSteps,
	sourcePath: string | null,
	isNew: boolean,
): boolean {
	const [settledFor, setSettledFor] = useState<string | null>(null);
	const isMissing = isNew && file !== null && areUnread(file) && file.steps.some(lacksTypedPlace);
	useEffect(() => {
		if (!isMissing || !sourcePath) return;
		let isCurrent = true;
		const settle = () => {
			if (isCurrent) setSettledFor(sourcePath);
		};
		void read().then(settle);
		const timer = setTimeout(settle, PATIENCE_MS);
		return () => {
			isCurrent = false;
			clearTimeout(timer);
		};
	}, [isMissing, sourcePath, read]);
	return isLoaded && (!isMissing || settledFor === sourcePath);
}
