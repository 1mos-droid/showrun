import { Spinner } from "@heroui/react";
import { type ComponentType, type ReactNode, useId } from "react";
import { Button } from "@/components/ui/button";
import { BookmarkSimple, ClosedCaptioning, CodeFile, File, TimerIcon } from "@/components/ui/icons";
import { useI18n } from "@/contexts/I18nContext";
import { sayDuration } from "./clock";
import type { StepResults } from "./useStepResults";

/** A shorter time isn't worth mentioning. */
const WORTH_CUTTING_MS = 500;

function Row({
	icon: Icon,
	action,
	isDisabled,
	onPress,
	children,
}: {
	icon: ComponentType<{ className?: string; "aria-hidden"?: "true" }>;
	/** What the button says. Without one, there is nothing to do yet. */
	action?: string;
	isDisabled?: boolean;
	onPress?: () => void;
	children: ReactNode;
}) {
	const id = useId();
	return (
		<li className="flex min-h-8 items-center gap-2.5 pl-3 pr-1">
			<Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
			<span id={id} className="min-w-0 flex-1 text-xs">
				{children}
			</span>
			{action && (
				<Button
					variant="ghost"
					size="sm"
					aria-describedby={id}
					disabled={isDisabled}
					onPress={onPress}
				>
					{action}
				</Button>
			)}
		</li>
	);
}

/** What the steps can do for this video. Whatever is done, or isn't there, is left out. */
export function StepResultsCard({
	results,
	isExporting,
	onMakeGuide,
	onSaveScript,
	isSavingScript,
}: {
	results: StepResults;
	/** One export at a time. */
	isExporting?: boolean;
	onMakeGuide?: () => void;
	/** Saves the demo for the command line. */
	onSaveScript?: () => void;
	isSavingScript?: boolean;
}) {
	const { t, locale } = useI18n();
	const { waitingMs, notes, areNotesShown, chapters } = results;
	const rows = [
		waitingMs === null ? (
			<Row key="looking" icon={TimerIcon}>
				<span role="status" className="flex items-center gap-2 text-muted-foreground">
					{t("steps.waits.looking", "Looking for waiting time…")}
					<Spinner size="sm" color="current" />
				</span>
			</Row>
		) : (
			waitingMs >= WORTH_CUTTING_MS && (
				<Row
					key="waits"
					icon={TimerIcon}
					action={t("steps.waits.cut", "Cut out")}
					onPress={() => void results.cutWaiting()}
				>
					{t("steps.waits.found", "{{time}} of waiting", {
						time: sayDuration(waitingMs, locale),
					})}
				</Row>
			)
		),
		notes > 0 && !areNotesShown && (
			<Row
				key="notes"
				icon={ClosedCaptioning}
				action={t("steps.captions.show", "Show as captions")}
				onPress={results.showNotesAsCaptions}
			>
				{t("steps.captions.notes", "{{count}} notes", { count: notes })}
			</Row>
		),
		chapters.length > 1 && (
			<Row
				key="chapters"
				icon={BookmarkSimple}
				action={t("steps.chapters.copy", "Copy list")}
				onPress={() => void results.copyChapters()}
			>
				{t("steps.chapters.count", "{{count}} chapters", { count: chapters.length })}
			</Row>
		),
		onMakeGuide && (
			<Row
				key="guide"
				icon={File}
				action={t("guide.create", "Create…")}
				isDisabled={isExporting}
				onPress={onMakeGuide}
			>
				{t("guide.title", "Written guide")}
			</Row>
		),
		onSaveScript && (
			<Row
				key="script"
				icon={CodeFile}
				action={
					isSavingScript
						? t("steps.script.saving", "Saving…")
						: t("steps.script.save", "Save…")
				}
				isDisabled={isSavingScript}
				onPress={onSaveScript}
			>
				{t("steps.script.title", "Demo script")}
			</Row>
		),
	].filter(Boolean);
	if (!rows.length) return null;
	return (
		<ul
			aria-label={t("steps.thisVideo", "This video")}
			className="mb-3 rounded-xl border border-separator py-1"
		>
			{rows}
		</ul>
	);
}
