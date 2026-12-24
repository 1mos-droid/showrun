import { useCallback, useEffect, useState } from "react";
import type { DesktopControlStatus } from "@/shared/desktopControl";

/**
 * The switch for the mouse and keyboard, which connected agents and "Shoot
 * again" need. Its state is missing where the app can't do it at all.
 */
export function useDesktopControl() {
	const control = window.electronAPI?.desktopControl;
	const [state, setState] = useState<DesktopControlStatus>();
	const [isBusy, setBusy] = useState(false);

	useEffect(() => {
		let isCurrent = true;
		const load = () =>
			void control?.()
				.then((result) => {
					if (isCurrent) setState(result);
				})
				.catch(() => undefined);
		load();
		// Someone comes back after installing what was missing.
		window.addEventListener("focus", load);
		return () => {
			isCurrent = false;
			window.removeEventListener("focus", load);
		};
	}, [control]);

	/** Null when it couldn't be changed. */
	const change = useCallback(
		async (enabled: boolean) => {
			setBusy(true);
			try {
				const result = (await control?.(enabled)) ?? null;
				if (result) setState(result);
				return result;
			} catch {
				return null;
			} finally {
				setBusy(false);
			}
		},
		[control],
	);
	return { state, isBusy, change };
}
