import { useEffect, useState } from "react";
import type { ShootStatus } from "@/shared/shootAgain";

/** How shooting a demo again is going. Null when nobody did since the app started. */
export function useShootStatus(): ShootStatus | null {
	const [status, setStatus] = useState<ShootStatus | null>(null);
	useEffect(() => {
		const api = window.electronAPI?.shootAgain;
		if (!api) return;
		const take = (next: ShootStatus | null) =>
			setStatus((now) => (next && next.version > (now?.version ?? 0) ? next : now));
		const stop = api.onStatus(take);
		void api.status().then(take, () => undefined);
		return stop;
	}, []);
	return status;
}
