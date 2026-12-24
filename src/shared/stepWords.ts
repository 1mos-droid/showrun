import type { PlannedStep } from "./agentSteps";

// What a step does, in a few words: for the editor, for the question when a
// step can't be done, and for agents.

/** Looks a text up in the person's language, as `t` from `useI18n` does. */
export type Words = (
	key: string,
	english: string,
	vars?: Record<string, string | number>,
) => string;

/** For agents and logs. */
export const inEnglish: Words = (_key, english, vars = {}) =>
	english.replace(/\{\{(\w+)\}\}/g, (token, name) => String(vars[name] ?? token));

const KEYS: Record<string, string> = {
	ctrl: "Ctrl",
	control: "Ctrl",
	cmd: "Cmd",
	super: "Super",
	alt: "Alt",
	option: "Option",
	shift: "Shift",
	enter: "Enter",
	return: "Enter",
	esc: "Esc",
	escape: "Esc",
	tab: "Tab",
	space: "Space",
	backspace: "Backspace",
	delete: "Delete",
	up: "↑",
	down: "↓",
	left: "←",
	right: "→",
	pageup: "Page Up",
	pagedown: "Page Down",
	home: "Home",
	end: "End",
};

/** "ctrl+shift+t" as people write it. */
export function describeKeys(chord: string): string {
	return chord
		.split(/\+(?!$)/)
		.map((key) => KEYS[key.toLowerCase()] ?? (key.length === 1 ? key.toUpperCase() : key))
		.join("+");
}

/** Long texts are cut short, so that a sentence stays readable. */
export const shorten = (text: string, length = 60) => {
	const line = text.replace(/\s+/g, " ").trim();
	return line.length > length ? `${line.slice(0, length - 1).trimEnd()}…` : line;
};

function describeClick({ button = "left", count = 1, label, near }: PlannedStep, t: Words) {
	const kind = button !== "left" ? button : count > 1 ? "double" : "left";
	if (!label)
		return {
			left: t("steps.click", "Click"),
			double: t("steps.doubleClick", "Double-click"),
			right: t("steps.rightClick", "Right-click"),
			middle: t("steps.middleClick", "Middle-click"),
		}[kind];
	const on = { label: shorten(label), near: shorten(near?.text ?? "") };
	if (kind === "left" && near)
		return t("steps.clickLabelNear", "Click “{{label}}” next to “{{near}}”", on);
	return {
		left: t("steps.clickLabel", "Click “{{label}}”", on),
		double: t("steps.doubleClickLabel", "Double-click “{{label}}”", on),
		right: t("steps.rightClickLabel", "Right-click “{{label}}”", on),
		middle: t("steps.middleClickLabel", "Middle-click “{{label}}”", on),
	}[kind];
}

/** One step in the person's own words where there are any, else what it does. */
export function describeStep(step: PlannedStep, t: Words = inEnglish): string {
	const { action, label } = step;
	const on = { label: shorten(label ?? "") };
	switch (action) {
		case "chapter":
			return step.note ?? "";
		case "click":
			return describeClick(step, t);
		case "move":
			return label
				? t("steps.pointAt", "Point at “{{label}}”", on)
				: t("steps.move", "Move the pointer");
		case "drag":
			return label ? t("steps.dragLabel", "Drag “{{label}}”", on) : t("steps.drag", "Drag");
		case "scroll": {
			const { dx = 0, dy = 0 } = step;
			if (Math.abs(dx) > Math.abs(dy))
				return dx > 0
					? t("steps.scrollRight", "Scroll right")
					: t("steps.scrollLeft", "Scroll left");
			return dy < 0 ? t("steps.scrollUp", "Scroll up") : t("steps.scrollDown", "Scroll down");
		}
		case "type":
			return step.text
				? t("steps.type", "Type “{{text}}”", { text: shorten(step.text) })
				: t("steps.typePrivate", "Type private text");
		case "keys":
			return t("steps.press", "Press {{keys}}", { keys: describeKeys(step.keys ?? "") });
		case "wait":
			return t("steps.wait", "Wait {{seconds}} s", {
				seconds: Math.round((step.durationMs ?? 0) / 100) / 10,
			});
		case "focus_window":
			return t("steps.focusWindow", "Bring “{{title}}” to the front", {
				title: shorten(step.window?.title ?? ""),
			});
		case "select":
			return t("steps.select", "Choose “{{value}}”", { value: shorten(step.value ?? "") });
		case "navigate":
			return t("steps.navigate", "Open {{page}}", { page: shorten(step.value ?? "") });
	}
}
