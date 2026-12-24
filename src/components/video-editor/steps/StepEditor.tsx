import { type ReactNode, useState } from "react";
import { LastTakePicture } from "@/components/shoot-again/LastTakePicture";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/contexts/I18nContext";
import { useShortcuts } from "@/contexts/ShortcutsContext";
import type { AgentStepsFile, PlannedStep } from "@/shared/agentSteps";
import type { Words } from "@/shared/stepWords";
import { SavedField } from "./fields";
import { type ChosenPlace, PlaceDialog } from "./PlaceDialog";
import { changeStep, isKeys, momentOf, type StepRow } from "./plan";
import { pressedKeys } from "./pressedKeys";
import { nameRow } from "./stepNames";
import { usePicture } from "./usePicture";
import type { TakeSteps } from "./useTakeSteps";

type Props = {
	take: TakeSteps;
	file: AgentStepsFile;
	row: StepRow;
	/** How long the recording is. */
	endMs: number;
	disabled: boolean;
};
type Change = (change: Partial<PlannedStep>) => void;
type FieldsProps = { step: PlannedStep; isWeb: boolean; disabled: boolean; change: Change };

/** One of a few choices, with a name above it. */
function Choice<T extends string>({
	label,
	value,
	options,
	disabled,
	onChange,
}: {
	label: string;
	value: T;
	options: { value: T; label: string }[];
	disabled: boolean;
	onChange(value: T): void;
}) {
	return (
		<div className="flex min-w-0 flex-1 flex-col gap-1.5">
			<Label className="text-xs text-muted-foreground">{label}</Label>
			<Select
				aria-label={label}
				value={value}
				disabled={disabled}
				onValueChange={(chosen) => {
					const option = options.find((each) => each.value === chosen);
					if (option) onChange(option.value);
				}}
			>
				<SelectTrigger>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{options.map((option) => (
						<SelectItem
							key={option.value}
							value={option.value}
							textValue={option.label}
						>
							{option.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}

type ClickKind = "left" | "double" | "right" | "middle";
const clicksOf = (t: Words): { value: ClickKind; label: string }[] => [
	{ value: "left", label: t("steps.click", "Click") },
	{ value: "double", label: t("steps.doubleClick", "Double-click") },
	{ value: "right", label: t("steps.rightClick", "Right-click") },
	{ value: "middle", label: t("steps.middleClick", "Middle-click") },
];
const kindOfClick = ({ button = "left", count = 1 }: PlannedStep): ClickKind =>
	button === "left" && count > 1 ? "double" : button;

function ClickFields({ step, isWeb, disabled, change }: FieldsProps) {
	const { t } = useI18n();
	// In a browser, Showrun only clicks once and with the left button.
	if (isWeb) return null;
	return (
		<Choice
			label={t("steps.kindOfClick", "Kind of click")}
			value={kindOfClick(step)}
			options={clicksOf(t)}
			disabled={disabled}
			onChange={(kind) =>
				change(
					kind === "double" ? { button: "left", count: 2 } : { button: kind, count: 1 },
				)
			}
		/>
	);
}

type Direction = "down" | "up" | "right" | "left";
const WAYS: Record<Direction, { dx: number; dy: number }> = {
	down: { dx: 0, dy: 1 },
	up: { dx: 0, dy: -1 },
	right: { dx: 1, dy: 0 },
	left: { dx: -1, dy: 0 },
};

function ScrollFields({ step: { dx = 0, dy = 0 }, isWeb, disabled, change }: FieldsProps) {
	const { t } = useI18n();
	const isSideways = Math.abs(dx) > Math.abs(dy);
	const direction: Direction = isSideways ? (dx > 0 ? "right" : "left") : dy < 0 ? "up" : "down";
	const amount = Math.abs(isSideways ? dx : dy);
	const most = isWeb ? 3000 : 50;
	const scroll = (way: Direction, by: number) =>
		change({ dx: WAYS[way].dx * by, dy: WAYS[way].dy * by });
	const names = {
		down: t("steps.scrollDown", "Scroll down"),
		up: t("steps.scrollUp", "Scroll up"),
		right: t("steps.scrollRight", "Scroll right"),
		left: t("steps.scrollLeft", "Scroll left"),
	};
	const ways = (Object.keys(names) as Direction[]).filter(
		(way) => !isWeb || way === "down" || way === "up",
	);
	return (
		<div className="flex gap-2">
			<Choice
				label={t("steps.direction", "Direction")}
				value={direction}
				options={ways.map((value) => ({ value, label: names[value] }))}
				disabled={disabled}
				onChange={(way) => scroll(way, amount)}
			/>
			<div className="flex w-24 shrink-0">
				<SavedField
					type="number"
					label={
						isWeb ? t("steps.pixels", "Pixels") : t("steps.wheelSteps", "Wheel steps")
					}
					value={String(amount)}
					disabled={disabled}
					onSave={(text) => {
						const by = Math.round(Math.abs(Number(text)));
						if (by) scroll(direction, Math.min(most, by));
					}}
				/>
			</div>
		</div>
	);
}

function TypeFields({ step: { text = "", secret }, isWeb, disabled, change }: FieldsProps) {
	const { t } = useI18n();
	const label = t("steps.private", "Ask me for it each time");
	return (
		<>
			{!secret && (
				<SavedField
					label={t("steps.text", "Text")}
					value={text}
					disabled={disabled}
					onSave={(typed) => change({ text: typed || undefined })}
				/>
			)}
			{!isWeb && (
				<div className="flex items-start gap-3">
					<div className="flex flex-1 flex-col gap-0.5">
						<span className="text-[13px]">{label}</span>
						<span className="text-xs leading-relaxed text-muted-foreground">
							{t("steps.privateAbout", "For passwords. Showrun never saves it.")}
						</span>
					</div>
					<Switch
						aria-label={label}
						checked={secret === true}
						disabled={disabled}
						onCheckedChange={(isPrivate) =>
							change({ secret: isPrivate || undefined, text: undefined })
						}
					/>
				</div>
			)}
		</>
	);
}

function KeyFields({ step: { keys = "" }, disabled, change }: FieldsProps) {
	const { t } = useI18n();
	const { isMac } = useShortcuts();
	return (
		<SavedField
			label={t("steps.keys", "Keys")}
			value={keys}
			placeholder="ctrl+s"
			disabled={disabled}
			hint={t("steps.keysAbout", "Press a shortcut, or type a key's name, like enter.")}
			problem={
				keys && !isKeys(keys)
					? t("steps.keysUnknown", "Showrun doesn't know this key.")
					: undefined
			}
			onKey={(event) => {
				const { value, selectionStart, selectionEnd } = event.currentTarget;
				const isEmpty = (selectionEnd ?? 0) - (selectionStart ?? 0) === value.length;
				const isAltGraph = event.getModifierState("AltGraph");
				const { key, code, ctrlKey, altKey, shiftKey, metaKey } = event;
				return pressedKeys(
					{ key, code, ctrlKey, altKey, shiftKey, metaKey, isAltGraph },
					isEmpty,
					isMac,
				);
			}}
			onSave={(typed) => change({ keys: typed.trim() || undefined })}
		/>
	);
}

function WaitFields({ step: { durationMs = 0 }, isWeb, disabled, change }: FieldsProps) {
	const { t } = useI18n();
	return (
		<SavedField
			type="number"
			label={t("steps.seconds", "Seconds")}
			value={String(Math.round(durationMs / 100) / 10)}
			disabled={disabled}
			onSave={(text) => {
				const ms = Math.round(Number(text) * 1000);
				if (ms > 0)
					change({ durationMs: Math.min(isWeb ? 15_000 : 60_000, Math.max(100, ms)) });
			}}
		/>
	);
}

/** What only this kind of step has. */
function OwnFields(props: FieldsProps) {
	const { t } = useI18n();
	const { step, disabled, change } = props;
	switch (step.action) {
		case "click":
			return <ClickFields {...props} />;
		case "scroll":
			return <ScrollFields {...props} />;
		case "type":
			return <TypeFields {...props} />;
		case "keys":
			return <KeyFields {...props} />;
		case "wait":
			return <WaitFields {...props} />;
		case "focus_window":
			return (
				<SavedField
					label={t("steps.windowTitle", "Window title")}
					value={step.window?.title ?? ""}
					disabled={disabled}
					onSave={(title) =>
						change({ window: title.trim() ? { title: title.trim() } : undefined })
					}
				/>
			);
		case "select":
			return (
				<SavedField
					label={t("steps.option", "Option")}
					value={step.value ?? ""}
					disabled={disabled}
					onSave={(value) => change({ value: value.trim() })}
				/>
			);
		case "navigate":
			return (
				<SavedField
					label={t("steps.page", "Page")}
					value={step.value ?? ""}
					placeholder="/settings"
					disabled={disabled}
					onSave={(value) => change({ value: value.trim() || undefined })}
				/>
			);
		default:
			return null;
	}
}

/** Where the step was, close up. */
function PlacePicture({
	take,
	ms,
	place,
	alt,
	children,
}: {
	take: TakeSteps;
	ms: number;
	place?: Pick<PlannedStep, "at" | "box">;
	alt: string;
	children: ReactNode;
}) {
	const { t } = useI18n();
	const { url, isMissing } = usePicture(take.picture, ms);
	return (
		<div className="flex flex-col gap-2">
			{url ? (
				<LastTakePicture url={url} at={place?.at} box={place?.box} alt={alt} />
			) : isMissing ? (
				<p className="text-xs text-muted-foreground">
					{t("steps.noPicture", "This picture couldn't be read.")}
				</p>
			) : (
				<Skeleton className="aspect-[2/1] w-full rounded-lg" />
			)}
			{children}
		</div>
	);
}

/** Everything about one step that can be changed for the next take. */
export function StepEditor({ take, file, row, endMs, disabled }: Props) {
	const { t } = useI18n();
	const [choosing, setChoosing] = useState<"at" | "to" | null>(null);
	const { step } = row;
	const isWeb = file.target?.kind === "web";
	const change: Change = (part) => void take.change(changeStep(file, step.id, part));
	const { action, at, box, to, label = "", note = "" } = step;
	const isDrag = action === "drag";
	const isOnPlace =
		action === "click" || action === "move" || isDrag || (isWeb && action === "type");
	const ms = momentOf(file, step.id, endMs);

	function choose({ at: chosen, seenMs, ...target }: ChosenPlace) {
		setChoosing(null);
		// How the end of a drag looked is read from the same picture as its start.
		if (choosing === "to") change({ to: chosen, toSelector: undefined, seenMs });
		else
			change({
				label: undefined,
				box: undefined,
				near: undefined,
				...target,
				at: chosen,
				selector: undefined,
				seenMs,
			});
	}

	if (action === "chapter")
		return (
			<SavedField
				label={t("steps.chapterTitle", "Title")}
				value={note}
				disabled={disabled}
				onSave={(title) => {
					if (title.trim()) change({ note: title.trim() });
				}}
			/>
		);
	return (
		<>
			{isOnPlace && (
				<PlacePicture take={take} ms={ms} place={step} alt={nameRow(row, isWeb, t)}>
					<div className="flex gap-2">
						<Button
							size="sm"
							variant="secondary"
							className="flex-1"
							disabled={disabled}
							onPress={() => setChoosing("at")}
						>
							{isDrag
								? t("steps.chooseStart", "Choose start")
								: t("steps.choosePlace", "Choose in the picture")}
						</Button>
						{isDrag && (
							<Button
								size="sm"
								variant="secondary"
								className="flex-1"
								disabled={disabled}
								onPress={() => setChoosing("to")}
							>
								{t("steps.chooseEnd", "Choose end")}
							</Button>
						)}
					</div>
				</PlacePicture>
			)}
			{isOnPlace && !isWeb && (
				<SavedField
					label={t("steps.label", "Text on it")}
					value={label}
					disabled={disabled}
					hint={
						label
							? undefined
							: at
								? t(
										"steps.noLabel",
										"Without text, Showrun looks for the same picture.",
									)
								: t("steps.labelAbout", "What the button says in your app.")
					}
					onSave={(text) => {
						const name = text.trim() || undefined;
						// Without a name it is found by how it looked.
						change({
							label: name,
							box: undefined,
							seenMs: name || !at ? undefined : ms,
						});
					}}
				/>
			)}
			<OwnFields step={step} isWeb={isWeb} disabled={disabled} change={change} />
			<SavedField
				isLong
				label={t("steps.note", "Note")}
				value={note}
				placeholder={t("steps.noteAbout", "For captions and the written guide")}
				disabled={disabled}
				onSave={(text) => change({ note: text.trim() })}
			/>
			{choosing && (
				<PlaceDialog
					take={take}
					title={
						choosing === "to"
							? t("steps.whereTo", "Where does the drag end?")
							: t("steps.whereIsIt", "What is this step on?")
					}
					startMs={ms}
					at={choosing === "to" ? to : at}
					box={choosing === "to" ? undefined : box}
					endMs={endMs}
					onChoose={choose}
					onClose={() => setChoosing(null)}
				/>
			)}
		</>
	);
}
