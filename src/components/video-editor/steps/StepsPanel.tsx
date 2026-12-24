import { Card, Spinner } from "@heroui/react";
import { type KeyboardEvent, memo, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { FilmSlate } from "@/components/ui/icons";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/contexts/I18nContext";
import type { AgentStepAction, AgentStepsFile } from "@/shared/agentSteps";
import type { TakeStepsChange } from "@/shared/takeSteps";
import { type ClipRegion, mapTimelineTimeToSourceTime } from "../types";
import { AddStepMenu } from "./AddStepMenu";
import {
	addStep,
	happensAt,
	isChanged,
	missingIn,
	moveStep,
	newStep,
	planRows,
	putBack,
	type StepRow as Row,
	removeStep,
	shownMs,
	stepAt,
} from "./plan";
import { ReshootReportCard } from "./ReshootReportCard";
import { StepResultsCard } from "./StepResultsCard";
import { StepRow } from "./StepRow";
import { nameRow } from "./stepNames";
import type { StepResults } from "./useStepResults";
import type { TakeSteps } from "./useTakeSteps";

type Props = {
	take: TakeSteps;
	file: AgentStepsFile;
	results: StepResults;
	clips: ClipRegion[];
	/** The step that the video is at. */
	currentId: string | null;
	isPlaying: boolean;
	/** How long the recording is. */
	endMs: number;
	/** Shows a moment of the recording. */
	onShow(ms: number): void;
	/** Starts shooting again. Undefined when that isn't possible here. */
	onShoot?: () => void;
	/** Makes a written guide. Undefined when that isn't possible here. */
	onMakeGuide?: () => void;
	isExporting?: boolean;
	/** Saves the demo as a script. Undefined when that isn't possible here. */
	onSaveScript?: () => void;
	isSavingScript?: boolean;
};

/** Where the keyboard goes once a change shows: to a step, or into its details. */
type Focus = { id: string; isInside?: boolean };

/** Focuses something, also while it still unfolds. */
function focusSoon(element: HTMLElement, tries = 10) {
	element.focus({ preventScroll: true });
	if (document.activeElement !== element && tries > 0)
		requestAnimationFrame(() => focusSoon(element, tries - 1));
}

const Panel = memo(function StepsPanel({
	take,
	file,
	results,
	clips,
	currentId,
	isPlaying,
	endMs,
	onShow,
	onShoot,
	onMakeGuide,
	isExporting,
	onSaveScript,
	isSavingScript,
}: Props) {
	const { t } = useI18n();
	const { read, isReading } = take;
	const list = useRef<HTMLOListElement>(null);
	const [openId, setOpenId] = useState<string | null>(null);
	const [focus, setFocus] = useState<Focus | null>(null);
	const focused = useRef<Focus | null>(null);
	const isWeb = file.target?.kind === "web";
	const rows = planRows(file);
	const next = rows.filter(({ state }) => state !== "removed");
	const unfinished = next.filter((row) => missingIn(row, isWeb));
	const after =
		rows.find(({ step }) => step.id === (openId ?? currentId)) ??
		// The first chapter is the heading of what comes at the start.
		(rows[0]?.step.action === "chapter" ? rows[0] : undefined);
	const change = (change: TakeStepsChange) => void take.change(change);
	const buttonOf = (id: string) =>
		list.current?.querySelector<HTMLElement>(`[data-step="${CSS.escape(id)}"]`);

	const { findStill } = results;
	useEffect(() => {
		// Both read the whole video, so one comes after the other.
		void read().then(findStill);
	}, [read, findStill]);
	useEffect(() => {
		if (!isPlaying || !currentId) return;
		const button = list.current?.querySelector(`[data-step="${CSS.escape(currentId)}"]`);
		button?.scrollIntoView({ block: "nearest" });
	}, [isPlaying, currentId]);
	// Rows come, go and change places, and the keyboard goes along.
	useEffect(() => {
		if (!focus || focused.current === focus) return;
		const { id, isInside } = focus;
		const button = buttonOf(id);
		if (!button) return;
		focused.current = focus;
		const details =
			isInside && document.getElementById(button.getAttribute("aria-controls") ?? "");
		const first = details && details.querySelector<HTMLElement>("input, textarea, button");
		focusSoon(first || button);
		button.scrollIntoView({ block: "nearest" });
	});

	function press({ step, done, state }: Row) {
		if (done) onShow(happensAt(done));
		if (state !== "removed") setOpenId(openId === step.id ? null : step.id);
	}
	function open(id: string) {
		setFocus({ id, isInside: true });
		setOpenId(id);
	}
	function add(action: AgentStepAction) {
		const step = newStep(action);
		change(addStep(file, step, after?.step.id ?? null));
		open(step.id);
	}
	function move(id: string, by: -1 | 1) {
		setFocus({ id });
		change(moveStep(file, id, by));
	}
	function remove({ step, state }: Row) {
		const at = rows.findIndex((row) => row.step.id === step.id);
		// A step of this take stays in the list, crossed out. A new one is gone.
		const neighbour = state === "new" ? (rows[at + 1] ?? rows[at - 1])?.step : step;
		if (neighbour) setFocus({ id: neighbour.id });
		if (openId === step.id) setOpenId(null);
		change(removeStep(file, step.id));
	}
	function undoAll() {
		const plan = file.next;
		change({ next: null });
		toast.info(t("steps.undone", "The next take is like this one again."), {
			action: {
				label: t("steps.redo", "Bring changes back"),
				onClick: () => change({ next: plan }),
			},
		});
	}
	function onKeyDown(event: KeyboardEvent<HTMLElement>) {
		const id = (event.target as HTMLElement).dataset.step;
		const row = rows.find(({ step }) => step.id === id);
		if (!row || event.ctrlKey || event.metaKey || event.shiftKey) return;
		const by = { ArrowUp: -1 as const, ArrowDown: 1 as const }[event.key];
		const isRemoving = event.key === "Delete" || event.key === "Backspace";
		if (!by && !isRemoving) return;
		event.preventDefault();
		const canChange = !isReading && row.state !== "removed";
		if (isRemoving) {
			if (canChange) remove(row);
		} else if (by && event.altKey) {
			if (canChange) move(row.step.id, by);
		} else if (by) {
			const neighbour = rows[rows.indexOf(row) + by];
			if (neighbour) buttonOf(neighbour.step.id)?.focus();
		}
	}

	return (
		<section aria-labelledby="steps-title" className="flex min-h-0 flex-1 flex-col">
			<header className="flex min-h-14 shrink-0 items-center justify-between gap-3 px-5 py-3">
				<Card.Title id="steps-title" className="text-[14px]">
					{t("steps.title", "Steps")}
				</Card.Title>
				<AddStepMenu
					isWeb={isWeb}
					after={after ? nameRow(after, isWeb, t) : null}
					disabled={isReading}
					onAdd={add}
				/>
			</header>
			<div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-3 pb-4">
				{isReading && (
					<p
						role="status"
						className="flex items-center gap-2 px-2.5 pb-3 text-xs text-muted-foreground"
					>
						<Spinner size="sm" color="current" />
						{t("steps.reading", "Reading what you clicked…")}
					</p>
				)}
				{file.reshot && (
					<ReshootReportCard
						report={file.reshot}
						shownMs={(ms) => shownMs(ms, clips)}
						onShow={onShow}
						onChange={(reshot) => change({ reshot })}
					/>
				)}
				<StepResultsCard
					results={results}
					isExporting={isExporting}
					onMakeGuide={onMakeGuide}
					onSaveScript={onSaveScript}
					isSavingScript={isSavingScript}
				/>
				{file.clicksOnly && !file.next && (
					<p className="px-2.5 pb-3 text-xs leading-relaxed text-muted-foreground">
						{t(
							"steps.clicksOnly",
							"Showrun saves your clicks, not what you typed. Add typing and scrolling yourself, and the next take does it too.",
						)}
					</p>
				)}
				<ol
					ref={list}
					aria-labelledby="steps-title"
					className="flex flex-col gap-0.5"
					onKeyDown={onKeyDown}
				>
					{rows.map((row) => {
						const { step, done } = row;
						return (
							<StepRow
								key={step.id}
								take={take}
								file={file}
								row={row}
								shownMs={done && shownMs(happensAt(done), clips)}
								isFirst={row === next[0]}
								isLast={row === next[next.length - 1]}
								isCurrent={step.id === currentId}
								isOpen={step.id === openId}
								endMs={endMs}
								disabled={isReading}
								onPress={() => press(row)}
								onMove={(by) => move(step.id, by)}
								onPutBack={() => {
									setFocus({ id: step.id });
									change(putBack(file, step.id));
								}}
								onRemove={() => remove(row)}
							/>
						);
					})}
				</ol>
			</div>
			{(onShoot || isChanged(file)) && (
				<footer className="flex shrink-0 flex-col gap-2.5 border-t border-separator px-5 py-3">
					{isChanged(file) && (
						<p className="text-xs leading-relaxed text-muted-foreground">
							{t(
								"steps.pending",
								"This video stays as it is. Shoot again to see your changes.",
							)}{" "}
							<button
								type="button"
								className="cursor-pointer rounded text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
								onClick={undoAll}
							>
								{t("steps.undoAll", "Undo all changes")}
							</button>
						</p>
					)}
					{onShoot && (
						<Button
							variant="secondary"
							className="w-full"
							onPress={() => {
								const [first] = unfinished;
								if (first) open(first.step.id);
								else onShoot();
							}}
						>
							<FilmSlate />
							{unfinished.length
								? t("steps.finish", "Finish the steps")
								: t("shootAgain.title", "Shoot again")}
						</Button>
					)}
				</footer>
			)}
		</section>
	);
});

/** The steps of the open recording. It follows the playhead, but only from step to step. */
export function StepsPanel({
	currentTime,
	...props
}: Omit<Props, "currentId"> & {
	/** Where the video is, in seconds. */
	currentTime: number;
}) {
	const ms = mapTimelineTimeToSourceTime(currentTime * 1000, props.clips);
	return <Panel {...props} currentId={stepAt(props.file, ms)} />;
}
