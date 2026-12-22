import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/button";
import { HudInteractionContext } from "../contexts/HudInteractionContext";
import {
	canUseNativeHudMenus,
	HudMenu,
	isNativeHudMenuShowing,
	replayDismissingPress,
	resetNativeHudMenuAvailability,
} from "./HudMenu";
import { DropdownItem } from "./PopoverScaffold";

function render() {
	return renderToStaticMarkup(
		<HudInteractionContext.Provider value={{ onMouseEnter: vi.fn(), onMouseLeave: vi.fn() }}>
			<HudMenu
				open={false}
				onOpenChange={vi.fn()}
				trigger={
					<Button variant="ghost" size="icon" aria-label="Countdown delay">
						3
					</Button>
				}
				items={[{ kind: "check", id: "delay:3", label: "3 sec", checked: true }]}
				onSelect={vi.fn()}
			/>
		</HudInteractionContext.Provider>,
	);
}

afterEach(() => {
	vi.unstubAllGlobals();
	resetNativeHudMenuAvailability();
});

describe("HudMenu", () => {
	it("renders the trigger as a direct child, so bar button styles still apply", () => {
		vi.stubGlobal("window", { electronAPI: { hudOverlayShowMenu: vi.fn() } });
		const html = render();
		expect(html).toMatch(/^<button/);
		expect(html).toContain('aria-haspopup="menu"');
		expect(html).toContain('aria-expanded="false"');
	});

	it("shows a disabled item as disabled in the in-app menu", () => {
		vi.stubGlobal("window", { electronAPI: {} });
		const html = renderToStaticMarkup(
			<DropdownItem icon={null} disabled onClick={vi.fn()}>
				No camera found
			</DropdownItem>,
		);
		expect(html).toMatch(/disabled/);
		expect(isNativeHudMenuShowing()).toBe(false);
	});

	it("uses the in-app menu when the native menu bridge is missing", () => {
		vi.stubGlobal("window", { electronAPI: {} });
		expect(canUseNativeHudMenus()).toBe(false);
		vi.stubGlobal("window", { electronAPI: { hudOverlayShowMenu: vi.fn() } });
		expect(canUseNativeHudMenus()).toBe(true);
	});
});

describe("replayDismissingPress", () => {
	type FakeButton = {
		disabled: boolean;
		click: ReturnType<typeof vi.fn>;
		closest: (selector: string) => unknown;
		contains: (other: unknown) => boolean;
	};
	function button({ inBar = true, disabled = false } = {}): FakeButton {
		const self: FakeButton = {
			disabled,
			click: vi.fn(),
			closest: (selector) =>
				selector === "button"
					? self
					: selector === "[data-hud-surface]" && inBar
						? {}
						: null,
			contains: (other) => other === self,
		};
		return self;
	}
	function release(target: EventTarget, on: unknown) {
		const event = new Event("pointerup");
		Object.defineProperty(event, "target", { value: on });
		target.dispatchEvent(event);
	}

	it("presses the bar button whose click closed the menu", () => {
		const target = new EventTarget();
		const trigger = button();
		const other = button();
		replayDismissingPress(trigger as unknown as Element, target);
		release(target, other);
		expect(other.click).toHaveBeenCalledOnce();
		// Only the first release counts.
		release(target, other);
		expect(other.click).toHaveBeenCalledOnce();
	});

	it("ignores the menu's own trigger, disabled and outside buttons, and late releases", () => {
		vi.useFakeTimers();
		try {
			for (const on of [null, button({ disabled: true }), button({ inBar: false })]) {
				const target = new EventTarget();
				replayDismissingPress(button() as unknown as Element, target);
				release(target, on);
				if (on) expect((on as FakeButton).click).not.toHaveBeenCalled();
			}
			const target = new EventTarget();
			const trigger = button();
			replayDismissingPress(trigger as unknown as Element, target);
			release(target, trigger);
			expect(trigger.click).not.toHaveBeenCalled();

			const late = button();
			const lateTarget = new EventTarget();
			replayDismissingPress(button() as unknown as Element, lateTarget, 400);
			vi.advanceTimersByTime(401);
			release(lateTarget, late);
			expect(late.click).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
});
