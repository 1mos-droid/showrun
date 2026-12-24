import type { useI18n } from "@/contexts/I18nContext";
import { resolveExportStatusModel } from "../exportStatusModel";
import { type ExportLoadingMessage, getExportLoadingMessages } from "./exportLoadingMessages";
import type { useExportSession } from "./useExportSession";
import type { useExportSettings } from "./useExportSettings";

type Input = {
	t: ReturnType<typeof useI18n>["t"];
	session: ReturnType<typeof useExportSession>;
	settings: ReturnType<typeof useExportSettings>;
	durationSeconds: number | null;
};

export function useExportStatusViewModel({ t, session, settings, durationSeconds }: Input) {
	const status = resolveExportStatusModel({
		isExporting: session.isExporting,
		exportProgress: session.exportProgress,
		exportFormat: session.output,
		exportPipelineModel: settings.exportPipelineModel,
	});
	const exportRenderSpeedLabel = status.renderSpeedFps
		? t("editor.exportStatus.renderSpeed", "Render speed {{fps}} FPS", {
				fps: status.renderSpeedFps,
			})
		: null;
	let exportPhaseLabel = t("editor.exportStatus.exporting", "Exporting");
	let exportHeadlines: readonly ExportLoadingMessage[] | undefined;
	const { exportProgress, part } = session;
	let { exportDisplayProgress } = status;
	if (session.output === "guide") {
		if (status.isExportSaving) exportPhaseLabel = t("guide.saving", "Saving the guide…");
		else if (exportProgress) exportPhaseLabel = t("guide.pictures", "Taking the pictures…");
		else exportPhaseLabel = t("guide.reading", "Reading the steps…");
	} else if (part) {
		exportPhaseLabel = t("guide.gif", "GIF {{number}} of {{total}}", {
			number: part.number,
			total: part.count,
		});
		exportDisplayProgress = (100 * (part.number - 1) + exportDisplayProgress) / part.count;
	} else if (session.isOptimizingGif) {
		exportPhaseLabel = t("editor.exportStatus.optimizingGif", "Optimizing GIF…");
	} else if (status.isExportSaving) {
		exportPhaseLabel =
			session.output === "gif"
				? t("editor.exportStatus.savingGif", "Saving GIF…")
				: t("editor.exportStatus.savingVideo", "Saving video…");
	} else if (status.isExportFinalizing) {
		exportPhaseLabel = status.isGifFinalizing
			? t("editor.exportStatus.encodingGif", "Finishing GIF…")
			: t("editor.exportStatus.finishingVideo", "Finishing video…");
	} else {
		exportHeadlines = getExportLoadingMessages(durationSeconds);
	}
	return {
		...status,
		exportDisplayProgress,
		exportRenderSpeedLabel,
		exportPhaseLabel,
		exportHeadlines,
	};
}
