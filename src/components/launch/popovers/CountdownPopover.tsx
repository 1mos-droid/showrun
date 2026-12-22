import type { ReactElement } from "react";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import type { HudMenuItem } from "@/lib/hudMenu";
import { CountdownDelayIcon } from "../CountdownDelayIcon";
import { HudMenu } from "./HudMenu";
import { useLaunchPopoverCoordinator } from "./LaunchPopoverCoordinator";

const POPOVER_ID = "countdown";
const COUNTDOWN_OPTIONS = [0, 3, 5, 10];

export function CountdownPopover({
	trigger,
	countdownDelay,
	onSelectDelay,
}: {
	trigger: ReactElement;
	countdownDelay: number;
	onSelectDelay: (delay: number) => void;
}) {
	const t = useScopedT("launch");
	const { locale } = useI18n();
	const { isOpen, requestOpen, requestClose } = useLaunchPopoverCoordinator();
	const open = isOpen(POPOVER_ID);
	const formatDelay = (delay: number, unitDisplay: "short" | "long" = "short") =>
		delay === 0
			? t("recording.noDelay")
			: new Intl.NumberFormat(locale, {
					style: "unit",
					unit: "second",
					unitDisplay,
				}).format(delay);
	const tooltip = t("recording.settingValue", "{{setting}}: {{value}}", {
		setting: t("recording.countdownDelay"),
		value: formatDelay(countdownDelay),
	});

	const items: HudMenuItem[] = [
		{ kind: "heading", label: t("recording.countdownDelay") },
		...COUNTDOWN_OPTIONS.map(
			(delay): HudMenuItem => ({
				kind: "check",
				id: `delay:${delay}`,
				label: formatDelay(delay),
				checked: countdownDelay === delay,
			}),
		),
	];
	const icons = Object.fromEntries(
		COUNTDOWN_OPTIONS.map((delay) => [
			`delay:${delay}`,
			<CountdownDelayIcon key={delay} seconds={delay} className="size-4" />,
		]),
	);

	return (
		<HudMenu
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) {
					requestClose(POPOVER_ID);
					return;
				}
				requestOpen(POPOVER_ID);
			}}
			trigger={trigger}
			items={items}
			icons={icons}
			onSelect={(id) => {
				const delay = Number(id.slice("delay:".length));
				if (COUNTDOWN_OPTIONS.includes(delay)) onSelectDelay(delay);
			}}
			align="center"
			label={t("recording.countdownDelay")}
			tooltip={tooltip}
			description={formatDelay(countdownDelay, "long")}
		/>
	);
}
