import { type PointerEvent, useEffect, useRef, useState } from "react";
import styles from "./LiveWindow.module.css";
import { areaBetween, areaIn, type LiveArea, type LiveBox } from "./liveBoxes";
import type { LiveFeed } from "./liveFeed";
import { orderLive } from "./useLive";

type Rect = { left: number; top: number; width: number; height: number };

/** Where what is shared is in this window now. */
export function sharedRect(feed: LiveFeed): Rect | null {
	const { canvas } = feed;
	const [from, to] = [feed.placeOf({ x: 0, y: 0 }), feed.placeOf({ x: 1, y: 1 })];
	if (!from || !to || !canvas.isConnected) return null;
	const shown = canvas.getBoundingClientRect();
	const scale = shown.width / canvas.width;
	return {
		left: shown.left + from.x * scale,
		top: shown.top + from.y * scale,
		width: (to.x - from.x) * scale,
		height: (to.y - from.y) * scale,
	};
}

const percent = ({ x, y, width, height }: LiveArea) => ({
	left: `${x * 100}%`,
	top: `${y * 100}%`,
	width: `${width * 100}%`,
	height: `${height * 100}%`,
});

/**
 * Here someone draws over what nobody may read, and clicks on a box to take it
 * away. It is there only before going on air, because everyone would see it.
 */
export function BlurLayer({
	feed,
	boxes,
	onChange,
}: {
	feed: LiveFeed;
	boxes: readonly LiveBox[];
	onChange: (boxes: readonly LiveBox[]) => void;
}) {
	const layer = useRef<HTMLDivElement>(null);
	const [rect, setRect] = useState<Rect | null>(null);
	const [from, setFrom] = useState<{ x: number; y: number }>();
	const [drawn, setDrawn] = useState<LiveArea | null>(null);

	useEffect(() => {
		feed.restCamera(true);
		// The shared window can change its size in the meantime.
		let shown = "";
		const look = () => {
			const next = sharedRect(feed);
			if (JSON.stringify(next) !== shown) setRect(next);
			shown = JSON.stringify(next);
			frame = requestAnimationFrame(look);
		};
		let frame = requestAnimationFrame(look);
		return () => {
			cancelAnimationFrame(frame);
			feed.restCamera(false);
		};
	}, [feed]);

	useEffect(() => {
		const press = (event: KeyboardEvent) => {
			if (event.key === "Escape") void orderLive({ do: "blur", isBlurring: false });
			if (event.key === "Backspace" || event.key === "Delete") onChange(boxes.slice(0, -1));
		};
		window.addEventListener("keydown", press);
		return () => window.removeEventListener("keydown", press);
	}, [boxes, onChange]);

	const placeOf = ({ clientX, clientY }: PointerEvent) => {
		const { left, top, width, height } = layer.current!.getBoundingClientRect();
		return { x: (clientX - left) / width, y: (clientY - top) / height };
	};

	function letGo(event: PointerEvent) {
		if (!from) return;
		const place = placeOf(event);
		const area = areaBetween(from, place);
		setFrom(undefined);
		setDrawn(null);
		if (area)
			return onChange([
				...boxes,
				{ ...area, id: crypto.randomUUID(), drawnIn: { ...feed.size } },
			]);
		const clicked = [...boxes].reverse().find((box) => {
			const { x, y, width, height } = areaIn(box, feed.size);
			return place.x >= x && place.x <= x + width && place.y >= y && place.y <= y + height;
		});
		if (clicked) onChange(boxes.filter((box) => box !== clicked));
	}

	if (!rect) return null;
	return (
		<div
			ref={layer}
			className={styles.blurLayer}
			style={rect}
			data-testid="blur-layer"
			onPointerDown={(event) => {
				if (event.button !== 0) return;
				event.currentTarget.setPointerCapture(event.pointerId);
				setFrom(placeOf(event));
			}}
			onPointerMove={(event) => from && setDrawn(areaBetween(from, placeOf(event)))}
			onPointerUp={letGo}
			onPointerCancel={() => {
				setFrom(undefined);
				setDrawn(null);
			}}
		>
			{boxes.map((box) => (
				<div
					key={box.id}
					className={styles.blurBox}
					style={percent(areaIn(box, feed.size))}
				/>
			))}
			{drawn && <div className={styles.blurBox} data-new="" style={percent(drawn)} />}
		</div>
	);
}
