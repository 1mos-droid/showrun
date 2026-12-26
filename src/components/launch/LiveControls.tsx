import { Spinner } from "@heroui/react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { EyeSlash, GearSix, MonitorIcon, PauseIcon, PlayIcon, XIcon } from "@/components/ui/icons";
import { SlidingHighlight } from "@/components/ui/sliding-highlight";
import { toast } from "@/components/ui/toast";
import { useScopedT } from "@/contexts/I18nContext";
import type { LiveOptions, LiveOrder, LiveStatus } from "@/shared/live";
import { orderLive } from "../live/useLive";
import { HudTooltip } from "./HudTooltip";
import styles from "./LaunchWindow.module.css";
import { MarqueeText } from "./MarqueeText";
import { HudMenu } from "./popovers/HudMenu";
import { useLaunchPopoverCoordinator } from "./popovers/LaunchPopoverCoordinator";

const order = (wish: LiveOrder) =>
	void orderLive(wish).catch((error) => toast.error(String(error?.message ?? error)));

/** The time since it went on air, like 1:05 or 1:02:03. */
function OnAirTime({ sinceMs }: { sinceMs: number }) {
	const [nowMs, setNowMs] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNowMs(Date.now()), 250);
		return () => clearInterval(timer);
	}, []);
	const seconds = Math.max(0, Math.floor((nowMs - sinceMs) / 1000));
	const two = (value: number) => String(value).padStart(2, "0");
	const [hours, minutes] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60];
	return (
		<span role="timer" aria-live="off" className="text-base font-semibold tabular-nums">
			{hours ? `${hours}:${two(minutes)}` : minutes}:{two(seconds % 60)}
		</span>
	);
}

const SETTINGS = {
	savesTake: "savesTake",
	isForObs: "forObs",
	usesCamera: "camera",
	isQuiet: "quiet",
} as const;

function LiveSettings({ options, offersCamera, notifications }: LiveStatus) {
	const t = useScopedT("live");
	const { isOpen, requestOpen, requestClose } = useLaunchPopoverCoordinator();
	return (
		<HudMenu
			open={isOpen("live")}
			onOpenChange={(isWanted) => (isWanted ? requestOpen("live") : requestClose("live"))}
			items={(Object.keys(SETTINGS) as (keyof LiveOptions)[])
				.filter((id) => id !== "isQuiet" || notifications !== "unknown")
				.filter((id) => id !== "usesCamera" || offersCamera)
				.map((id) => ({
					kind: "check",
					id,
					label: t(SETTINGS[id]),
					checked: options[id],
				}))}
			onSelect={(id) => {
				if (id in SETTINGS)
					order({
						do: "setOptions",
						options: { [id]: !options[id as keyof LiveOptions] },
					});
			}}
			label={t("settings")}
			tooltip={t("settings")}
			trigger={
				<Button variant="ghost" size="icon" iconSize="lg" aria-label={t("settings")}>
					<GearSix className="size-5" />
				</Button>
			}
		/>
	);
}

/** The recording bar while live mode is on. Nothing of this is in what people see. */
export function LiveControls({
	status,
	isChoosing,
	onChoose,
}: {
	status: LiveStatus;
	isChoosing: boolean;
	onChoose: () => void;
}) {
	const t = useScopedT("live");
	const { phase, sourceName, isSourceGone, isHeld, onAirSinceMs, keys } = status;
	const { isBlurring } = status;
	const stop = () => order({ do: "stop" });

	if (phase === "choosing" || phase === "opening") {
		return (
			<div className={`${styles.recordingControls} ${styles.liveControls}`}>
				<Spinner size="sm" />
				<span className="text-sm text-muted-foreground">
					{t(phase === "choosing" ? "choose" : "opening")}
				</span>
				<HudTooltip label={t("cancel")}>
					<Button
						variant="ghost"
						size="icon"
						iconSize="lg"
						aria-label={t("cancel")}
						onClick={stop}
					>
						<XIcon className="size-5" />
					</Button>
				</HudTooltip>
			</div>
		);
	}

	const chooseAgain = isSourceGone && (
		<HudTooltip label={t("sourceGone")}>
			<Button
				variant="secondary"
				className={styles.wideButton}
				disabled={isChoosing}
				onClick={onChoose}
			>
				<MonitorIcon className="size-4" />
				{t("chooseAgain")}
			</Button>
		</HudTooltip>
	);

	if (phase === "ready") {
		return (
			<div
				role="group"
				aria-label={t("goLive")}
				className={`${styles.recordingControls} ${styles.liveControls} sliding-highlight-group`}
			>
				<SlidingHighlight items=".button--ghost" />
				<Button
					variant="destructive"
					className={`${styles.wideButton} ${styles.onAirButton}`}
					disabled={isSourceGone}
					onClick={() => order({ do: "goOnAir" })}
				>
					<span aria-hidden="true" className={styles.recDot} />
					{t("goOnAir")}
				</Button>
				{chooseAgain ||
					(sourceName && (
						<div className="w-[120px] min-w-0 overflow-hidden px-2 text-[13px]">
							<MarqueeText text={sourceName} />
						</div>
					))}
				<HudTooltip label={t(isBlurring ? "blurDone" : "blur")}>
					<Button
						variant="ghost"
						size="icon"
						iconSize="lg"
						className={styles.hudAction}
						disabled={isSourceGone}
						aria-label={t("blur")}
						aria-pressed={isBlurring}
						onClick={() => order({ do: "blur", isBlurring: !isBlurring })}
					>
						<EyeSlash className="size-5" />
					</Button>
				</HudTooltip>
				<LiveSettings {...status} />
				<span aria-hidden="true" className={styles.sourceDivider} />
				<HudTooltip label={t("stopAbout")}>
					<Button
						variant="ghost"
						size="icon"
						iconSize="lg"
						aria-label={t("stopAbout")}
						onClick={stop}
					>
						<XIcon className="size-5" />
					</Button>
				</HudTooltip>
			</div>
		);
	}

	const holdLabel = t(isHeld ? "goOn" : "hold");
	return (
		<div
			role="group"
			aria-label={t("onAir")}
			className={`${styles.recordingControls} ${styles.liveControls} sliding-highlight-group`}
		>
			<SlidingHighlight items=".button--ghost" />
			<HudTooltip label={t("stopAbout")}>
				<Button
					variant="ghost"
					size="icon"
					className={styles.hudAction}
					aria-label={t("stopAbout")}
					onClick={stop}
				>
					<span aria-hidden="true" className="size-4 rounded-[3px] bg-danger" />
				</Button>
			</HudTooltip>
			<div className={styles.onAir} data-held={isHeld || undefined}>
				<span className={styles.onAirLabel}>{t(isHeld ? "onHold" : "onAir")}</span>
				{onAirSinceMs !== null && <OnAirTime sinceMs={onAirSinceMs} />}
			</div>
			<span aria-hidden="true" className={styles.sourceDivider} />
			{chooseAgain}
			<HudTooltip label={keys.hold ? `${holdLabel} (${keys.hold})` : holdLabel}>
				<Button
					variant="ghost"
					size="icon"
					className={styles.hudAction}
					aria-label={holdLabel}
					aria-pressed={isHeld}
					onClick={() => order({ do: "hold", isHeld: !isHeld })}
				>
					{isHeld ? (
						<PlayIcon weight="fill" className="size-5" />
					) : (
						<PauseIcon weight="fill" className="size-5" />
					)}
				</Button>
			</HudTooltip>
		</div>
	);
}
