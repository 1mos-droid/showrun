import { describe, expect, it } from "vitest";
import { desktopKind } from "./desktopKind";

describe("desktopKind", () => {
	it("tells the desktops apart", () => {
		expect(desktopKind({}, "win32")).toBe("windows");
		expect(desktopKind({}, "darwin")).toBe("macos");
		expect(desktopKind({ HYPRLAND_INSTANCE_SIGNATURE: "abc" }, "linux")).toBe("hyprland");
		expect(desktopKind({ XDG_SESSION_TYPE: "x11", DISPLAY: ":0" }, "linux")).toBe("x11");
		expect(desktopKind({ XDG_SESSION_TYPE: "wayland" }, "linux")).toBe("wayland");
		expect(desktopKind({ WAYLAND_DISPLAY: "wayland-0" }, "linux")).toBe("wayland");
		expect(desktopKind({}, "aix")).toBe("other");
	});
});
