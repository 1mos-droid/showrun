import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * A callback that stays the same from render to render and always does the
 * latest thing. Memoized components that get it don't render again for it.
 */
export function useLatestCallback<Args extends unknown[], Result>(
	callback: (...args: Args) => Result,
): (...args: Args) => Result {
	const latest = useRef(callback);
	useLayoutEffect(() => {
		latest.current = callback;
	});
	return useCallback((...args: Args) => latest.current(...args), []);
}
