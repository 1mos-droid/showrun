import { useEffect, useState } from "react";
import type { TakeSteps } from "./useTakeSteps";

type Shown = { ms: number; url?: string; isMissing?: boolean };

/** How a take looked at a moment. The last picture stays until the next one is there. */
export function usePicture(picture: TakeSteps["picture"], ms: number, width?: number) {
	const [shown, setShown] = useState<Shown>();
	useEffect(() => {
		let isCurrent = true;
		const show = (next: Shown) => {
			if (isCurrent) setShown(next);
		};
		picture(ms, width).then(
			(url) => show({ ms, url }),
			() => show({ ms, isMissing: true }),
		);
		return () => {
			isCurrent = false;
		};
	}, [picture, ms, width]);
	return { ...shown, isLoading: shown?.ms !== ms };
}
