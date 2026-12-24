import { Checkbox, Label } from "@heroui/react";
import { useId, useState } from "react";
import { CaretDown } from "@/components/ui/icons";
import { MotionReveal } from "@/components/ui/MotionReveal";
import { useI18n } from "@/contexts/I18nContext";
import type { ReshootReport } from "@/shared/reshootReport";
import { sayReshootNote } from "@/shared/reshootWords";
import { formatClock } from "./clock";

type Props = {
	report: ReshootReport;
	/** When the finished video shows a moment of the recording. */
	shownMs(ms: number): number | null;
	onShow(ms: number): void;
	onChange(report: ReshootReport): void;
};

/** What to look at in a take that was shot again, and what else changed. */
export function ReshootReportCard({ report, shownMs, onShow, onChange }: Props) {
	const { t } = useI18n();
	const more = useId();
	const title = useId();
	const [isOpen, setOpen] = useState(false);
	/** What was ticked off stays in its place until someone looks at something else. */
	const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
	const notes = report.notes.map((note, index) => ({ note, index }));
	const toCheck = notes.filter(({ note, index }) => note.check || ticked.has(index));
	const others = notes.filter((each) => !toCheck.includes(each));
	const isDone = !report.notes.some(({ check }) => check);
	const { before, after } = report.lengthMs;

	function tick(index: number, isTicked: boolean) {
		setTicked((now) => new Set([...now, index]));
		onChange({
			...report,
			notes: report.notes.map(({ check, ...note }, at) =>
				(at === index ? !isTicked : check) ? { ...note, check: true } : note,
			),
		});
	}

	return (
		<section
			aria-labelledby={title}
			className="mb-3 flex flex-col gap-2 rounded-xl border border-separator px-3 py-2.5"
		>
			<div>
				<h3 id={title} className="text-[13px] font-medium">
					{isDone
						? t("steps.takeChecked", "This take is checked")
						: t("steps.checkTake", "Check this take")}
				</h3>
				<p className="text-xs text-muted-foreground">
					{t("steps.takeLength", "It is {{after}} long. The one before was {{before}}.", {
						after: formatClock(after),
						before: formatClock(before),
					})}
				</p>
			</div>
			{toCheck.length > 0 && (
				<ul className="flex flex-col gap-2">
					{toCheck.map(({ note, index }) => {
						const at = note.atMs === undefined ? null : shownMs(note.atMs);
						return (
							<li key={index} className="flex items-start gap-2">
								<Checkbox
									className="min-w-0 flex-1"
									isSelected={!note.check}
									onChange={(isTicked) => tick(index, isTicked)}
								>
									<Checkbox.Content className="items-start">
										<Checkbox.Control>
											<Checkbox.Indicator />
										</Checkbox.Control>
										<Label className="text-xs leading-relaxed font-normal">
											{sayReshootNote(note, t)}
										</Label>
									</Checkbox.Content>
								</Checkbox>
								{note.atMs !== undefined && at !== null && (
									<button
										type="button"
										aria-label={t("steps.showAt", "Show it at {{time}}", {
											time: formatClock(at),
										})}
										className="cursor-pointer rounded px-1 text-xs leading-relaxed text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
										onClick={() => onShow(note.atMs ?? 0)}
									>
										<time>{formatClock(at)}</time>
									</button>
								)}
							</li>
						);
					})}
				</ul>
			)}
			{others.length > 0 && (
				<div>
					<button
						type="button"
						aria-expanded={isOpen}
						aria-controls={more}
						className="flex w-full cursor-pointer items-center justify-between rounded text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent"
						onClick={() => setOpen(!isOpen)}
					>
						{t("steps.whatChanged", "What changed")}
						<CaretDown className="motion-caret size-3.5" aria-hidden="true" />
					</button>
					<MotionReveal open={isOpen} id={more}>
						<ul className="flex flex-col gap-1.5 pt-2 text-xs leading-relaxed text-muted-foreground">
							{others.map(({ note, index }) => (
								<li key={index}>{sayReshootNote(note, t)}</li>
							))}
						</ul>
					</MotionReveal>
				</div>
			)}
		</section>
	);
}
