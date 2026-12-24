import {
	AppWindowIcon,
	BookmarkSimple,
	Cursor,
	CursorSquare,
	Globe,
	Keyboard,
	Mouse,
	Move,
	SelectIcon,
	TextT,
	TimerIcon,
} from "@/components/ui/icons";
import type { AgentStepAction } from "@/shared/agentSteps";
import { describeStep, type Words } from "@/shared/stepWords";
import { missingIn, type StepRow } from "./plan";

export const STEP_ICONS: Record<AgentStepAction, typeof Cursor> = {
	chapter: BookmarkSimple,
	move: CursorSquare,
	click: Cursor,
	drag: Move,
	scroll: Mouse,
	type: TextT,
	keys: Keyboard,
	wait: TimerIcon,
	focus_window: AppWindowIcon,
	select: SelectIcon,
	navigate: Globe,
};

/** What a kind of step is called while it isn't filled in. */
export function nameAction(action: AgentStepAction, t: Words): string {
	switch (action) {
		case "chapter":
			return t("steps.chapter", "Chapter");
		case "move":
			return t("steps.move", "Move the pointer");
		case "click":
			return t("steps.click", "Click");
		case "drag":
			return t("steps.drag", "Drag");
		case "scroll":
			return t("steps.scroll", "Scroll");
		case "type":
			return t("steps.typeText", "Type text");
		case "keys":
			return t("steps.pressKeys", "Press keys");
		case "wait":
			return t("steps.waitABit", "Wait");
		case "focus_window":
			return t("steps.focusAWindow", "Bring a window to the front");
		case "select":
			return t("steps.chooseOption", "Choose an option");
		case "navigate":
			return t("steps.openPage", "Open a page");
	}
}

/** What a step does, also while something is missing. */
export function nameRow(row: StepRow, isWeb: boolean, t: Words): string {
	const { action, note } = row.step;
	const isUnfinished = action === "chapter" ? !note : missingIn(row, isWeb) !== null;
	return isUnfinished ? nameAction(action, t) : describeStep(row.step, t);
}

/** What someone still has to say about a step. */
export function sayMissing(missing: NonNullable<ReturnType<typeof missingIn>>, t: Words): string {
	return {
		place: t("steps.needsPlace", "Needs a place"),
		text: t("steps.needsText", "Needs text"),
		keys: t("steps.needsKeys", "Needs keys"),
		window: t("steps.needsWindow", "Needs a window"),
	}[missing];
}
