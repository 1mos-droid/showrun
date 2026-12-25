import type { BlurredArea } from "@/shared/blurredAreas";
import {
	type AnnotationRegion,
	BLUR_ANNOTATION_STRENGTH,
	DEFAULT_ANNOTATION_STYLE,
} from "../types";

/** Blur effects over these parts of the picture, from the beginning until then. */
export function blurAreas(areas: readonly BlurredArea[], endMs: number): AnnotationRegion[] {
	return areas.map(({ x, y, width, height }, index) => ({
		id: `annotation-blurred-${index + 1}`,
		type: "blur",
		startMs: 0,
		endMs,
		content: "",
		position: { x: x * 100, y: y * 100 },
		size: { width: width * 100, height: height * 100 },
		style: { ...DEFAULT_ANNOTATION_STYLE },
		zIndex: index,
		trackIndex: index,
		blurIntensity: BLUR_ANNOTATION_STRENGTH,
	}));
}
