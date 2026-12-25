import type { AspectRatio } from "@/utils/aspectRatioUtils";
import type { CursorStyle } from "../types";

// How a take from one of Showrun's built-in phones opens in the editor: in a
// tall frame, with the Touch pointer, a soft fingertip that glides to each tap.
// Turning the pointer off is the editor's own Show cursor switch.

export function phoneTakeLook(): {
	cursorStyle: CursorStyle;
	showCursor: boolean;
	aspectRatio: AspectRatio;
} {
	return { cursorStyle: "dot", showCursor: true, aspectRatio: "9:16" };
}
