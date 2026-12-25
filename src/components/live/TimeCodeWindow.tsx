import { useEffect, useRef } from "react";
import { CODE_COLUMNS, CODE_ROWS, writeTimeCode } from "./timeCode";

/** Something that changes all the time, for the check of live mode. */
export function TimeCodeWindow() {
	const canvas = useRef<HTMLCanvasElement>(null);
	useEffect(() => {
		const context = canvas.current?.getContext("2d");
		if (!context) return;
		let next = 0;
		const draw = () => {
			writeTimeCode(Date.now()).forEach((isWhite, index) => {
				context.fillStyle = isWhite ? "#fff" : "#000";
				context.fillRect(index % CODE_COLUMNS, Math.floor(index / CODE_COLUMNS), 1, 1);
			});
			next = requestAnimationFrame(draw);
		};
		draw();
		return () => cancelAnimationFrame(next);
	}, []);
	return (
		<canvas
			ref={canvas}
			width={CODE_COLUMNS}
			height={CODE_ROWS}
			style={{ position: "fixed", inset: 0, width: "100%", height: "100%" }}
			className="[image-rendering:pixelated]"
		/>
	);
}
