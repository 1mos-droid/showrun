import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/button";
import { HudInteractionContext } from "../contexts/HudInteractionContext";
import { canUseNativeHudMenus, HudMenu, resetNativeHudMenuAvailability } from "./HudMenu";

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

	it("uses the in-app menu when the native menu bridge is missing", () => {
		vi.stubGlobal("window", { electronAPI: {} });
		expect(canUseNativeHudMenus()).toBe(false);
		vi.stubGlobal("window", { electronAPI: { hudOverlayShowMenu: vi.fn() } });
		expect(canUseNativeHudMenus()).toBe(true);
	});
});
