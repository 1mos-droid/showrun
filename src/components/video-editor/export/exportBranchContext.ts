import type { RefObject } from "react";
import type { useOptionalBilling } from "@/components/billing/BillingProvider";
import type { ExportSettings } from "@/lib/exporter/types";
import type { createExportDiagnostics } from "@/lib/feedback/exportDiagnostics";
import type { createSmokeExportProgressSampler } from "../smokeExportProgress";
import type { PendingExportSave } from "./exportPersistence";
import type { ExportRunnerInput } from "./exportRunnerSupport";
import type { VideoPart } from "./videoPart";

export type ExportOptions = {
	destination?: "download" | "share";
	agentOutputPath?: string;
	/** Makes a GIF of every one of these parts, in a folder of their own. */
	parts?: { folder: string; files: VideoPart[] };
};

export interface ExportBranchContext {
	input: ExportRunnerInput & { videoPath: string };
	settings: ExportSettings;
	options?: ExportOptions;
	billingRef: RefObject<ReturnType<typeof useOptionalBilling>>;
	previewWidth: number;
	previewHeight: number;
	effectiveShadowIntensity: number;
	diagnostics: ReturnType<typeof createExportDiagnostics>;
	smokeExportStartedAt: number | null;
	recordSmokeProgress: ReturnType<typeof createSmokeExportProgressSampler>["record"];
	smokeProgressSamples: ReturnType<typeof createSmokeExportProgressSampler>["samples"];
	exportWasCancelled: () => boolean;
	discardCancelledTemp: (pending: PendingExportSave) => Promise<void>;
	recordSuccessfulExport: () => void;
}
export type ExportBranchOutcome = { exit: false } | { exit: true; path?: string };
