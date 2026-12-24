import { type CSSProperties, useState } from "react";
import type { AgentStepBox, AgentStepPoint } from "@/shared/agentSteps";
import styles from "./LastTakePicture.module.css";

type Props = {
	url: string;
	/** Where the step was, to show that part and mark it. */
	at?: AgentStepPoint;
	/** Around the label that was clicked. */
	box?: AgentStepBox;
	alt: string;
};

/** This much of the recording's width is shown, in pixels of the picture. */
const PART = 480;

const percent = (share: number) => `${share * 100}%`;

/** Viewfinder brackets around a place in a picture. Everything else is a little darker. */
export function PlaceMark({ at, box }: { at: AgentStepPoint; box?: AgentStepBox }) {
	return (
		<span
			className={styles.mark}
			data-point={box ? undefined : true}
			style={
				box
					? {
							left: percent(box.x),
							top: percent(box.y),
							width: percent(box.width),
							height: percent(box.height),
						}
					: { left: percent(at.cx), top: percent(at.cy) }
			}
		/>
	);
}

/** What the last take showed, close enough to read the button in question. */
export function LastTakePicture({ url, at, box, alt }: Props) {
	const [width, setWidth] = useState(PART);
	const zoom = at ? Math.min(3, Math.max(1, width / PART)) : 1;
	const place = {
		"--zoom": zoom,
		"--cx": percent(at?.cx ?? 0.5),
		"--cy": percent(at?.cy ?? 0.5),
	} as CSSProperties;
	return (
		<div className={styles.frame}>
			<div className={styles.picture} style={place}>
				<img
					src={url}
					alt={alt}
					draggable={false}
					onLoad={({ currentTarget }) => setWidth(currentTarget.naturalWidth)}
				/>
				{at && <PlaceMark at={at} box={box} />}
			</div>
		</div>
	);
}
