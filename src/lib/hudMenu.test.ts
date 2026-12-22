import { describe, expect, it } from "vitest";
import {
	getHudMenuPopupPoint,
	HUD_MENU_MAX_ITEMS,
	HUD_MENU_MAX_LABEL_LENGTH,
	isInstantHudMenuClose,
	sanitizeHudMenuRequest,
} from "./hudMenu";

const anchor = { left: 120.4, top: 100.6, right: 156, bottom: 136 };

describe("sanitizeHudMenuRequest", () => {
	it("keeps well-formed items in order", () => {
		const request = sanitizeHudMenuRequest({
			anchor,
			items: [
				{ kind: "heading", label: "Microphone" },
				{ kind: "action", id: "mic-off", label: "Turn off microphone" },
				{ kind: "check", id: "mic:usb", label: "USB mic", checked: true },
				{
					kind: "check",
					id: "mic:built-in",
					label: "Built-in",
					checked: false,
					enabled: false,
				},
			],
		});
		expect(request).toEqual({
			anchor,
			items: [
				{ kind: "heading", label: "Microphone" },
				{ kind: "action", id: "mic-off", label: "Turn off microphone", enabled: true },
				{ kind: "check", id: "mic:usb", label: "USB mic", checked: true, enabled: true },
				{
					kind: "check",
					id: "mic:built-in",
					label: "Built-in",
					checked: false,
					enabled: false,
				},
			],
		});
	});

	it("drops malformed items and stray separators", () => {
		const request = sanitizeHudMenuRequest({
			anchor,
			items: [
				{ kind: "separator" },
				{ kind: "action", id: "", label: "No id" },
				{ kind: "action", id: "no-label", label: "   " },
				{ kind: "submenu", id: "x", label: "Unknown kind" },
				"text",
				{ kind: "check", id: "a", label: "A", checked: "yes" },
				{ kind: "separator" },
				{ kind: "separator" },
				{ kind: "action", id: "b", label: "B" },
				{ kind: "separator" },
			],
		});
		expect(request?.items).toEqual([
			{ kind: "check", id: "a", label: "A", checked: false, enabled: true },
			{ kind: "separator" },
			{ kind: "action", id: "b", label: "B", enabled: true },
		]);
	});

	it("turns control characters into spaces and caps label length", () => {
		const request = sanitizeHudMenuRequest({
			anchor,
			items: [
				{ kind: "action", id: "a", label: "Line one\nLine\ttwo\u0007" },
				{ kind: "action", id: "b", label: "x".repeat(HUD_MENU_MAX_LABEL_LENGTH + 50) },
			],
		});
		expect(request?.items[0]).toMatchObject({ label: "Line one Line two" });
		expect(request?.items[1].kind === "action" && request.items[1].label.length).toBe(
			HUD_MENU_MAX_LABEL_LENGTH,
		);
	});

	it("caps the number of items", () => {
		const items = Array.from({ length: HUD_MENU_MAX_ITEMS + 10 }, (_, index) => ({
			kind: "action",
			id: `item-${index}`,
			label: `Item ${index}`,
		}));
		expect(sanitizeHudMenuRequest({ anchor, items })?.items).toHaveLength(HUD_MENU_MAX_ITEMS);
	});

	it("keeps a menu that only explains why there is nothing to pick", () => {
		expect(
			sanitizeHudMenuRequest({
				anchor,
				items: [{ kind: "heading", label: "No webcams found" }],
			})?.items,
		).toEqual([{ kind: "heading", label: "No webcams found" }]);
	});

	it("rejects requests without a usable anchor or any item", () => {
		const items = [{ kind: "action", id: "a", label: "A" }];
		expect(sanitizeHudMenuRequest(null)).toBeNull();
		expect(sanitizeHudMenuRequest({ items })).toBeNull();
		expect(
			sanitizeHudMenuRequest({ anchor: { ...anchor, top: Number.NaN }, items }),
		).toBeNull();
		expect(sanitizeHudMenuRequest({ anchor: { ...anchor, left: 1e9 }, items })).toBeNull();
		expect(sanitizeHudMenuRequest({ anchor, items: [{ kind: "separator" }] })).toBeNull();
	});
});

describe("HUD menu placement and timing", () => {
	it("opens just above the trigger's top-left corner", () => {
		expect(getHudMenuPopupPoint(anchor)).toEqual({ x: 120, y: 95 });
		expect(getHudMenuPopupPoint({ left: -4, top: 2, right: 10, bottom: 20 })).toEqual({
			x: 0,
			y: 0,
		});
	});

	it("treats a menu closed within a moment as refused by the OS", () => {
		expect(isInstantHudMenuClose(1000, 1020)).toBe(true);
		expect(isInstantHudMenuClose(1000, 1600)).toBe(false);
	});
});
