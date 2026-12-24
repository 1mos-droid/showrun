import { Dropdown } from "@heroui/react";
import { useEffect, useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { SlidingDropdownMenu } from "@/components/ui/dropdown-menu";
import { DotsThree } from "@/components/ui/icons";
import { MotionReveal } from "@/components/ui/MotionReveal";
import { useI18n } from "@/contexts/I18nContext";
import { UI_SPRING_DURATION } from "@/lib/uiSpring";
import { cn } from "@/lib/utils";
import type { AgentStepsFile } from "@/shared/agentSteps";
import { formatClock } from "./clock";
import { missingIn, type StepRow as Row } from "./plan";
import { StepEditor } from "./StepEditor";
import { nameRow, STEP_ICONS, sayMissing } from "./stepNames";
import type { TakeSteps } from "./useTakeSteps";

type Props = {
	take: TakeSteps;
	file: AgentStepsFile;
	row: Row;
	/** When the finished video shows it. Null when it was cut out, undefined when it is new. */
	shownMs: number | null | undefined;
	isFirst: boolean;
	isLast: boolean;
	/** The video is at this step. */
	isCurrent: boolean;
	isOpen: boolean;
	/** How long the recording is. */
	endMs: number;
	disabled: boolean;
	onPress(): void;
	onMove(by: -1 | 1): void;
	onPutBack(): void;
	onRemove(): void;
};

export function StepRow({
	take,
	file,
	row,
	shownMs,
	isFirst,
	isLast,
	isCurrent,
	isOpen,
	endMs,
	disabled,
	onPress,
	onMove,
	onPutBack,
	onRemove,
}: Props) {
	const { t } = useI18n();
	const details = useId();
	const item = useRef<HTMLLIElement>(null);
	useEffect(() => {
		if (!isOpen) return;
		// Its details can end below the edge, and another row may fold above it.
		const timer = window.setTimeout(
			() => item.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }),
			UI_SPRING_DURATION,
		);
		return () => window.clearTimeout(timer);
	}, [isOpen]);
	const isWeb = file.target?.kind === "web";
	const isRemoved = row.state === "removed";
	const isChapter = row.step.action === "chapter";
	const Icon = STEP_ICONS[row.step.action];
	const name = nameRow(row, isWeb, t);
	const missing = isRemoved ? null : missingIn(row, isWeb);
	const about = missing
		? sayMissing(missing, t)
		: row.state === "new"
			? t("steps.new", "New")
			: row.state === "changed"
				? t("steps.changed", "Changed")
				: shownMs === null && !isChapter
					? t("steps.cutOut", "Cut out")
					: null;
	return (
		<li
			ref={item}
			className={cn(
				"group/step rounded-lg",
				isCurrent ? "bg-accent/10" : isOpen && "bg-default/50",
			)}
		>
			<div className="flex items-start">
				<button
					type="button"
					data-step={row.step.id}
					aria-expanded={isRemoved ? undefined : isOpen}
					aria-controls={isRemoved ? undefined : details}
					aria-current={isCurrent ? "step" : undefined}
					className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 rounded-lg py-2 pr-1 pl-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent"
					onClick={onPress}
				>
					{!isChapter && (
						<Icon
							aria-hidden="true"
							className={cn(
								"mt-0.5 size-4 shrink-0",
								isCurrent ? "text-accent" : "text-muted-foreground",
							)}
						/>
					)}
					<span className="min-w-0 flex-1">
						<span
							className={cn(
								"line-clamp-2 break-words",
								isChapter ? "showrun-label" : "text-[13px] leading-snug",
								isRemoved && "text-muted-foreground line-through",
							)}
						>
							{name}
						</span>
						{about && (
							<span
								className={cn(
									"mt-0.5 block text-xs",
									missing
										? "text-warning-soft-foreground"
										: row.state === "same"
											? "text-muted-foreground"
											: "text-accent",
								)}
							>
								{about}
							</span>
						)}
					</span>
					{typeof shownMs === "number" && (
						<time className="mt-px shrink-0 text-xs text-muted-foreground">
							{formatClock(shownMs)}
						</time>
					)}
				</button>
				{isRemoved ? (
					<Button
						variant="ghost"
						size="sm"
						className="mt-1 mr-1 h-7 px-2 text-xs"
						disabled={disabled}
						onPress={onPutBack}
					>
						{t("steps.putBack", "Put back")}
					</Button>
				) : (
					<Dropdown>
						<Button
							isIconOnly
							variant="ghost"
							size="sm"
							aria-label={t("ui.optionsFor", "Options for {{name}}", { name })}
							disabled={disabled}
							className="mt-1.5 mr-1 size-6 min-w-6 text-muted-foreground opacity-0 group-hover/step:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
						>
							<DotsThree />
						</Button>
						<Dropdown.Popover placement="bottom end" offset={4}>
							<SlidingDropdownMenu
								aria-label={t("ui.optionsFor", "Options for {{name}}", { name })}
							>
								<Dropdown.Item
									id="up"
									isDisabled={isFirst}
									onAction={() => onMove(-1)}
								>
									{t("steps.moveUp", "Move up")}
								</Dropdown.Item>
								<Dropdown.Item
									id="down"
									isDisabled={isLast}
									onAction={() => onMove(1)}
								>
									{t("steps.moveDown", "Move down")}
								</Dropdown.Item>
								<Dropdown.Item
									id="undo"
									isDisabled={row.state !== "changed"}
									onAction={onPutBack}
								>
									{t("steps.undoChange", "Undo the change")}
								</Dropdown.Item>
								<Dropdown.Item id="remove" variant="danger" onAction={onRemove}>
									{t("steps.remove", "Remove")}
								</Dropdown.Item>
							</SlidingDropdownMenu>
						</Dropdown.Popover>
					</Dropdown>
				)}
			</div>
			{!isRemoved && (
				<MotionReveal open={isOpen} id={details}>
					{isOpen && (
						<div className="flex flex-col gap-3 px-2.5 pt-1 pb-3">
							<StepEditor
								take={take}
								file={file}
								row={row}
								endMs={endMs}
								disabled={disabled}
							/>
						</div>
					)}
				</MotionReveal>
			)}
		</li>
	);
}
