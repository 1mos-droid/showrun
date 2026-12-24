import { type MouseEvent, useEffect, useRef, useState } from "react";
import { PlaceMark } from "@/components/shoot-again/LastTakePicture";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useI18n } from "@/contexts/I18nContext";
import type { AgentStepPoint, StepTarget } from "@/shared/agentSteps";
import { SliderControl } from "../SliderControl";
import { formatClock } from "./clock";
import { usePicture } from "./usePicture";
import type { TakeSteps } from "./useTakeSteps";

/** Large enough to read small buttons. */
const WIDTH = 1600;
/** The slider goes past many pictures. Only where it rests is one looked up. */
const REST_MS = 120;

export type ChosenPlace = StepTarget & { at: AgentStepPoint; seenMs: number };

type Props = {
	take: TakeSteps;
	/** What is being chosen. */
	title: string;
	/** Where to begin looking. */
	startMs: number;
	at?: AgentStepPoint;
	box?: StepTarget["box"];
	/** How long the recording is. */
	endMs: number;
	onChoose(place: ChosenPlace): void;
	onClose(): void;
};

function useResting(value: number) {
	const [resting, setResting] = useState(value);
	useEffect(() => {
		const timer = window.setTimeout(() => setResting(value), REST_MS);
		return () => window.clearTimeout(timer);
	}, [value]);
	return resting;
}

const share = (value: number, size: number) => Math.min(1, Math.max(0, value / size));

/** Someone clicks on what a step is on, in a picture of this take. */
export function PlaceDialog({ take, title, startMs, at, box, endMs, onChoose, onClose }: Props) {
	const { t } = useI18n();
	const [ms, setMs] = useState(startMs);
	const picture = usePicture(take.picture, useResting(ms), WIDTH);
	const [place, setPlace] = useState<ChosenPlace>();
	const [isReading, setReading] = useState(false);
	const asked = useRef(0);
	const label = place?.label;

	async function point(event: MouseEvent<HTMLElement>) {
		// Enter on the picture points at nothing.
		if (picture.ms === undefined || event.detail === 0) return;
		const area = event.currentTarget.getBoundingClientRect();
		const chosen = {
			at: {
				cx: share(event.clientX - area.left, area.width),
				cy: share(event.clientY - area.top, area.height),
			},
			seenMs: picture.ms,
		};
		const question = ++asked.current;
		setPlace(chosen);
		setReading(true);
		const target = await take.label(chosen.seenMs, chosen.at).catch(() => ({}));
		if (question !== asked.current) return;
		setPlace({ ...chosen, ...target });
		setReading(false);
	}

	function move(to: number) {
		asked.current++;
		setMs(to);
		setPlace(undefined);
		setReading(false);
	}

	const isAtStart = ms === startMs && !place;
	const mark = place ?? (isAtStart && at ? { at, box } : undefined);
	const says = isReading
		? t("steps.readingPlace", "Reading what it says…")
		: !place
			? t("steps.pointHere", "Click on it in the picture.")
			: label
				? t("steps.placeSays", "It says “{{label}}”.", { label })
				: t("steps.placeSilent", "No text there. Showrun will know it by how it looks.");
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-w-[920px]">
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription
						role="status"
						className="text-[13px] leading-relaxed text-muted-foreground"
					>
						{says}
					</DialogDescription>
				</DialogHeader>
				<div className="flex justify-center">
					{picture.url ? (
						<button
							type="button"
							aria-label={t("steps.pointHere", "Click on it in the picture.")}
							className="relative cursor-crosshair overflow-hidden rounded-lg outline outline-1 -outline-offset-1 outline-foreground/10"
							onClick={(event) => void point(event)}
						>
							<img
								src={picture.url}
								alt=""
								draggable={false}
								className="block max-h-[58vh] max-w-full select-none"
							/>
							{mark && !picture.isLoading && <PlaceMark {...mark} />}
						</button>
					) : picture.isMissing ? (
						<p role="alert" className="py-16 text-[13px] text-muted-foreground">
							{t("steps.noPicture", "This picture couldn't be read.")}
						</p>
					) : (
						<Skeleton className="aspect-video w-full rounded-lg" />
					)}
				</div>
				<SliderControl
					label={t("steps.anotherMoment", "Another moment")}
					value={ms}
					min={0}
					max={Math.max(1, Math.round(endMs))}
					step={50}
					onChange={move}
					formatValue={formatClock}
				/>
				<DialogFooter>
					<Button slot="close" variant="ghost">
						{t("common.actions.cancel", "Cancel")}
					</Button>
					<Button
						disabled={!place || isReading}
						onPress={() => {
							if (place) onChoose(place);
						}}
					>
						{t("steps.usePlace", "Use this place")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
