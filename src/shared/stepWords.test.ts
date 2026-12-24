import { describe, expect, it } from "vitest";
import type { PlannedStep } from "./agentSteps";
import { describeKeys, describeStep } from "./stepWords";

const words = (step: Omit<PlannedStep, "id">) => describeStep({ id: "a", ...step });

describe("steps in words", () => {
	it("names what is clicked", () => {
		expect(words({ action: "click", label: "New project" })).toBe("Click “New project”");
		expect(words({ action: "click", label: "Save", count: 2 })).toBe("Double-click “Save”");
		expect(words({ action: "click", label: "Row 3", button: "right", count: 1 })).toBe(
			"Right-click “Row 3”",
		);
		const box = { x: 0, y: 0, width: 0.1, height: 0.1 };
		expect(words({ action: "click", label: "Open", near: { text: "Invoice 1042", box } })).toBe(
			"Click “Open” next to “Invoice 1042”",
		);
		expect(words({ action: "click" })).toBe("Click");
	});

	it("says what is typed, but not what is private", () => {
		expect(words({ action: "type", text: "Website" })).toBe("Type “Website”");
		expect(words({ action: "type", text: `one\ntwo ${"x".repeat(80)}` })).toMatch(
			/^Type “one two x{50,}…”$/,
		);
		expect(words({ action: "type", secret: true })).toBe("Type private text");
	});

	it("writes keys the way keyboards do", () => {
		expect(describeKeys("ctrl+shift+t")).toBe("Ctrl+Shift+T");
		expect(describeKeys("ctrl++")).toBe("Ctrl++");
		expect(words({ action: "keys", keys: "enter" })).toBe("Press Enter");
	});

	it("covers the other actions", () => {
		expect(words({ action: "scroll", dy: 3 })).toBe("Scroll down");
		expect(words({ action: "scroll", dy: -3 })).toBe("Scroll up");
		expect(words({ action: "scroll", dx: -5, dy: 1 })).toBe("Scroll left");
		expect(words({ action: "wait", durationMs: 1540 })).toBe("Wait 1.5 s");
		expect(words({ action: "focus_window", window: { title: "Notes" } })).toBe(
			"Bring “Notes” to the front",
		);
		expect(words({ action: "chapter", note: "Create a project" })).toBe("Create a project");
		expect(words({ action: "move", label: "Help" })).toBe("Point at “Help”");
		expect(words({ action: "drag" })).toBe("Drag");
		expect(words({ action: "select", value: "Blue" })).toBe("Choose “Blue”");
		expect(words({ action: "navigate", value: "/pricing" })).toBe("Open /pricing");
	});
});
