import { Spinner } from "@heroui/react";
import { useI18n } from "@/contexts/I18nContext";

/** What the editor waits for, unless it is just a project. */
export function ProjectLoadingStatus({ label: other }: { label?: string }) {
	const { t } = useI18n();
	const label = other ?? t("ui.loadingProject", "Loading project…");
	return (
		<div className="grid h-screen place-items-center bg-editor-bg">
			<div
				role="status"
				aria-label={label}
				className="flex items-center gap-2.5 rounded-full border border-foreground/10 bg-surface px-4 py-2.5 text-sm font-medium text-foreground shadow-sm"
			>
				<span aria-hidden="true" className="flex motion-reduce:hidden">
					<Spinner size="sm" />
				</span>
				{label}
			</div>
		</div>
	);
}
