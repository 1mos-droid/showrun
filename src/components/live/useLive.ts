import { useEffect, useState } from "react";
import { LIVE_OFF, type LiveOrder, type LiveStatus } from "@/shared/live";

/** How far live mode is, in every window that asks. */
export function useLive(): LiveStatus {
	const [status, setStatus] = useState(LIVE_OFF);
	useEffect(() => {
		const { live } = window.electronAPI;
		let isKnown = false;
		const stop = live.onStatus((now) => {
			isKnown = true;
			setStatus(now);
		});
		void live.order({ do: "status" }).then((now) => {
			if (!isKnown) setStatus(now);
		});
		return stop;
	}, []);
	return status;
}

export const orderLive = (order: LiveOrder) => window.electronAPI.live.order(order);
