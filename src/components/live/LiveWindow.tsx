import { useEffect, useRef, useState } from "react";
import styles from "./LiveWindow.module.css";
import { LiveSession } from "./liveSession";

/**
 * What a call or a stream shares. Everyone sees this window, so nothing but the
 * picture is ever in it once it is on air.
 */
export function LiveWindow() {
	const place = useRef<HTMLDivElement>(null);
	const [error, setError] = useState("");

	useEffect(() => {
		const closing = new AbortController();
		let session: LiveSession | undefined;
		void LiveSession.start(closing.signal)
			.then(async (started) => {
				session = started;
				if (closing.signal.aborted) return started.close();
				started.feed.onDraw = (canvas) => {
					// With blur boxes, the finished picture is on another canvas.
					if (canvas.parentNode !== place.current) place.current?.replaceChildren(canvas);
				};
				started.feed.keepDrawing(0);
				if (started.setup.isCheck) (await import("./liveCheck")).offerCheck(started);
			})
			.catch((reason) => {
				if (closing.signal.aborted) return;
				console.error("Live mode could not start:", reason);
				setError(reason instanceof Error ? reason.message : String(reason));
			});
		return () => {
			closing.abort();
			session?.close();
		};
	}, []);

	return (
		<main className={styles.window}>
			<div ref={place} className={styles.picture} />
			{error && (
				<p role="alert" className={styles.error}>
					{error}
				</p>
			)}
		</main>
	);
}
