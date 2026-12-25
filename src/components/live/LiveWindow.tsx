import { useEffect, useRef, useState } from "react";
import { useScopedT } from "@/contexts/I18nContext";
import { BlurLayer } from "./BlurLayer";
import styles from "./LiveWindow.module.css";
import type { LiveBox } from "./liveBoxes";
import { LiveSession } from "./liveSession";
import { useLive } from "./useLive";

/**
 * What a call or a stream shares. Everyone sees this window, so once it is on
 * air, nothing but the picture is ever in it.
 */
export function LiveWindow() {
	const t = useScopedT("live");
	const status = useLive();
	const place = useRef<HTMLDivElement>(null);
	const [session, setSession] = useState<LiveSession>();
	const [boxes, setBoxes] = useState<readonly LiveBox[]>([]);

	useEffect(() => {
		let isClosed = false;
		let opened: LiveSession | undefined;
		void LiveSession.open()
			.then(async (started) => {
				if (isClosed) return started.close();
				opened = started;
				started.feed.onDraw = (canvas, _tookMs, isRepeat) => {
					started.drawn(canvas, isRepeat);
					// With blur boxes, the finished picture is on another canvas.
					if (canvas.parentNode === place.current) return;
					// It has the size of the window, not the one the renderer gives it.
					canvas.removeAttribute("style");
					place.current?.replaceChildren(canvas);
				};
				started.feed.keepDrawing(0);
				if (started.setup.isCheck) (await import("./liveCheck")).offerCheck(started);
				setSession(started);
			})
			.catch((error) => {
				console.error("Live mode could not start:", error);
				void window.electronAPI.live.report({
					do: "notShown",
					problem: String(error?.message ?? error),
				});
			});
		return () => {
			isClosed = true;
			opened?.close();
		};
	}, []);

	useEffect(() => {
		void session?.follow(status);
	}, [session, status]);

	useEffect(() => {
		session?.feed.blur(boxes);
	}, [session, boxes]);

	return (
		<main className={styles.window}>
			<div ref={place} className={styles.picture} />
			{status.isBlurring && <p className={styles.hint}>{t("blurHint")}</p>}
			{status.isBlurring && session && (
				<BlurLayer feed={session.feed} boxes={boxes} onChange={setBoxes} />
			)}
			{status.phase === "ready" && !status.isBlurring && (
				<div className={styles.hint}>
					<p>{t("windowHint")}</p>
					{status.options.isForObs && <p>{t("obsSound")}</p>}
					{status.keys.zoom && (
						<p>{t("keyZoom", undefined, { key: status.keys.zoom })}</p>
					)}
					{status.keys.hold && (
						<p>{t("keyHold", undefined, { key: status.keys.hold })}</p>
					)}
					{status.camera && (
						<p>{t("cameraOn", undefined, { name: status.camera.name })}</p>
					)}
					{status.isWholeScreen && <p>{t("wholeScreen")}</p>}
					{status.isWholeScreen && status.notifications !== "off" && (
						<p>{t("notificationsOn")}</p>
					)}
				</div>
			)}
		</main>
	);
}
