import { toast } from "@/components/ui/toast";
import { useLatestCallback } from "@/hooks/useLatestCallback";
import { getActiveLocale, translate } from "@/i18n/runtime";
import { splitTakeName } from "@/shared/takeName";
import { safeFileName } from "../export/exportFileName";
import type { FinishedVideo } from "../export/finishedFrames";
import { stopGifSizeEstimates } from "../export/gifEstimateCache";
import type { TakeSteps } from "../steps/useTakeSteps";
import { drawGuide } from "./drawGuide";
import { planGuide } from "./guidePlan";
import { writeGuide } from "./writeGuide";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Makes a written guide from the steps that the finished video shows. */
export function useGuideExport(input: FinishedVideo, take: TakeSteps) {
	const { session, projectName, videoPath, videoPlaybackRef } = input;

	/** Writes the guide into a folder and gives its page. */
	const makeGuide = useLatestCallback(
		async (folder: string, title: string = splitTakeName(projectName).demo) => {
			const api = window.electronAPI?.exportFolder;
			if (!api || !videoPath || session.isExporting) return;
			const { exportRunIdRef, cancelledExportRunIdRef, exporterRef } = session;
			const runId = exportRunIdRef.current + 1;
			exportRunIdRef.current = runId;
			cancelledExportRunIdRef.current = null;
			const isOver = () => exportRunIdRef.current !== runId;
			const abort = new AbortController();
			exporterRef.current = { cancel: () => abort.abort() };
			session.setIsExporting(true);
			session.setOutput("guide");
			session.setPart(null);
			session.setExportProgress(null);
			session.setGifOptimization(null);
			session.setExportError(null);
			session.setExportedFilePath(undefined);
			session.clearPendingExportSave();
			session.setSuggestedFileName(folder.split(/[\\/]/).pop());
			const show = (currentFrame: number, totalFrames: number, isSaving = false) => {
				if (isOver()) return;
				session.setExportProgress({
					currentFrame,
					totalFrames,
					percentage: (100 * currentFrame) / totalFrames,
					estimatedTimeRemaining: 0,
					...(isSaving ? { phase: "saving" } : {}),
				});
			};
			try {
				await stopGifSizeEstimates();
				const file = await take.read();
				if (isOver()) return;
				const plan = planGuide({
					title,
					steps: file?.steps ?? [],
					clips: input.timeline.clipRegions,
					annotations: input.timeline.annotationRegions,
					crop: input.appearance.cropRegion,
					t: translate,
				});
				if (!plan.sections.length)
					throw new Error(translate("guide.empty", "This video doesn't show any steps."));
				const pictures = await drawGuide(input, plan, {
					signal: abort.signal,
					onPicture: show,
				});
				if (isOver()) return;
				const files = writeGuide(plan, pictures, {
					t: translate,
					language: getActiveLocale(),
				});
				show(files.pictures.length, files.pictures.length, true);
				const page = await api.saveGuide(folder, files);
				if (isOver()) return;
				session.setExportedFilePath(page);
				return page;
			} catch (error) {
				if (isOver()) return;
				console.error("Could not make the guide:", error);
				session.setExportError(messageOf(error));
			} finally {
				if (!isOver()) {
					session.setIsExporting(false);
					exporterRef.current = null;
					videoPlaybackRef.current?.regenerateFrame();
				}
			}
		},
	);

	/** Asks for a folder first, because the pictures take a moment. */
	const exportGuide = useLatestCallback(async () => {
		const api = window.electronAPI?.exportFolder;
		if (!api || session.isExporting) return;
		try {
			const name = translate("guide.folder", "{{name}} guide", {
				name: safeFileName(projectName),
			});
			const folder = await api.choose(
				name,
				translate("guide.chooseFolder", "Choose where to save the guide"),
			);
			if (!folder) return;
			await makeGuide(folder);
		} catch (error) {
			toast.error(translate("guide.failed", "The guide couldn't be saved"), {
				description: messageOf(error),
			});
		}
	});

	return { makeGuide, exportGuide };
}
