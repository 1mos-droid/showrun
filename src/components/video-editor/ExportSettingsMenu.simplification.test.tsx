import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ExportSettingsMenu } from "./ExportSettingsMenu";

vi.mock("@/contexts/I18nContext", () => {
	const t = (key: string, fallback?: string) => fallback ?? key;
	return { useI18n: () => ({ t }), useScopedT: () => t };
});
vi.mock("@/components/billing/BillingProvider", () => ({ useOptionalBilling: () => null }));

it.each(["mp4", "gif"] as const)("shows %s frame rate in the main export settings", (format) => {
	const render = (advanced: boolean) =>
		renderToStaticMarkup(
			<ExportSettingsMenu
				exportFormat={format}
				exportQuality="medium"
				exportEncodingMode="balanced"
				mp4FrameRate={30}
				gifFrameRate={15}
				gifLoop
				gifSizePreset="medium"
				advancedExportSettings={advanced}
				nativeMetalExport
				nvidiaCudaExportAvailable
			/>,
		);
	const basic = render(false);
	expect(basic).toContain("FPS");
	expect(basic).not.toContain("NVIDIA CUDA");
	if (format === "mp4") {
		expect(basic).toContain("Use Native Metal export (beta)");
		expect(basic).toContain("Advanced");
		expect(render(true)).toContain("NVIDIA CUDA");
	} else {
		expect(basic).not.toContain("Native Metal");
		expect(basic).not.toContain("Advanced");
	}
});

it("offers a guide only when somebody knows the steps", () => {
	const menu = (isChosen?: boolean, linkMode = false) =>
		renderToStaticMarkup(
			<ExportSettingsMenu
				exportFormat="mp4"
				exportQuality="medium"
				exportEncodingMode="balanced"
				mp4FrameRate={30}
				gifFrameRate={15}
				gifLoop
				gifSizePreset="medium"
				linkMode={linkMode}
				guide={isChosen === undefined ? undefined : { isChosen, onChoose: () => undefined }}
			/>,
		);
	expect(menu()).not.toContain("Guide");
	expect(menu(false)).toContain("Guide");
	expect(menu(false)).toContain("FPS");
	const chosen = menu(true);
	expect(chosen).toContain("Export guide");
	expect(chosen).not.toContain("FPS");
	// A share link always is a video.
	expect(menu(true, true)).not.toContain("Export guide");
});
