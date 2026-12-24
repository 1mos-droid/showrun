import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { PAID_PLANS } from "@/shared/paidPlans";

const billing = vi.hoisted(() => ({
	officialRelease: true,
	pricingOpen: true,
	openPricing: vi.fn(),
	status: { billing: { plan: "free" } },
	catalog: null,
	desktopLicense: { result: { state: "inactive" } },
}));
vi.mock("./BillingProvider", () => ({
	useBilling: () => billing,
	useOptionalBilling: () => billing,
}));
vi.mock("@/contexts/I18nContext", () => ({
	useI18n: () => ({ t: (_key: string, fallback?: string) => fallback ?? "", locale: "en" }),
	useScopedT: () => (_key: string, fallback?: string) => fallback ?? "",
}));

import { ExportSettingsMenu } from "@/components/video-editor/ExportSettingsMenu";
import { PricingModal } from "./PricingModal";
import { showUpgradePromotion, UpgradeButton } from "./UpgradeButton";

afterEach(() => vi.unstubAllEnvs());

it("is free by default, with no price, upgrade button or note about use at work", () => {
	expect(PAID_PLANS).toBe(false);
	vi.stubEnv("DEV", false);
	expect(showUpgradePromotion()).toBe(false);
	expect(renderToStaticMarkup(<UpgradeButton />)).toBe("");
	expect(renderToStaticMarkup(<PricingModal onSignIn={() => undefined} />)).toBe("");
	const exportMenu = renderToStaticMarkup(
		<ExportSettingsMenu exportFormat="mp4" exportQuality="medium" onExport={() => undefined} />,
	);
	expect(exportMenu).not.toContain("Upgrade");
	expect(exportMenu).not.toContain("commercial use");
});
