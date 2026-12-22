import { ToggleButton } from "@heroui/react";
import {
	type AriaAttributes,
	cloneElement,
	isValidElement,
	type ReactElement,
	type ReactNode,
	useId,
} from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SlidingHighlightGroup } from "@/components/ui/sliding-highlight";
import { HudTooltip } from "../HudTooltip";
import styles from "../LaunchWindow.module.css";
import "../launchTheme.css";
import { useHudInteraction } from "../contexts/HudInteractionContext";

export function DropdownItem({
	onClick,
	selected,
	icon,
	children,
	trailing,
	disabled,
}: {
	onClick: () => void;
	selected?: boolean;
	icon: ReactNode;
	children: ReactNode;
	trailing?: ReactNode;
	disabled?: boolean;
}) {
	const content = (
		<>
			<span className="shrink-0">
				{isValidElement(icon)
					? cloneElement(icon as ReactElement<{ weight?: string }>, {
							weight: selected ? "fill" : "regular",
						})
					: icon}
			</span>
			<span className="truncate">{children}</span>
			{trailing}
		</>
	);
	return selected === undefined ? (
		<Button
			variant="ghost"
			className="w-full justify-start gap-3"
			isDisabled={disabled}
			onClick={onClick}
		>
			{content}
		</Button>
	) : (
		<ToggleButton
			variant="ghost"
			isSelected={selected}
			className="w-full justify-start gap-3"
			isDisabled={disabled}
			onClick={onClick}
		>
			{content}
		</ToggleButton>
	);
}

export function HudPopover({
	open,
	onOpenChange,
	trigger,
	children,
	align = "center",
	label,
	tooltip,
	description,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	trigger: ReactElement;
	children: ReactNode;
	align?: "start" | "center" | "end";
	label?: string;
	tooltip?: string;
	description?: string;
}) {
	const { onMouseEnter } = useHudInteraction();
	const descriptionId = useId();
	const describedTrigger = description
		? cloneElement(trigger as ReactElement<AriaAttributes>, {
				"aria-describedby": descriptionId,
			})
		: trigger;
	return (
		<Popover open={open} onOpenChange={onOpenChange} modal={true}>
			<PopoverTrigger asChild>
				{tooltip ? (
					<HudTooltip label={tooltip} suppressed={open}>
						{describedTrigger}
					</HudTooltip>
				) : (
					describedTrigger
				)}
			</PopoverTrigger>
			{description && (
				<span id={descriptionId} className="sr-only">
					{description}
				</span>
			)}
			<PopoverContent
				aria-label={label}
				className={`launch-theme ${styles.menuCard} ${styles.electronNoDrag}`}
				style={{ display: "flex", flexDirection: "column" }}
				data-hud-interactive
				unstyled
				side="top"
				align={align}
				sideOffset={8}
				avoidCollisions
				collisionPadding={10}
				usePortal={false}
				onMouseEnter={onMouseEnter}
			>
				<SlidingHighlightGroup items=".button--ghost, .toggle-button--ghost">
					{children}
				</SlidingHighlightGroup>
			</PopoverContent>
		</Popover>
	);
}
