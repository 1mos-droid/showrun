import {
	cloneElement,
	type ReactElement,
	type ReactNode,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import type { HudMenuItem, HudMenuResult } from "@/lib/hudMenu";
import { HudTooltip } from "../HudTooltip";
import styles from "../LaunchWindow.module.css";
import menuStyles from "./HudMenu.module.css";
import { DropdownItem, HudPopover } from "./PopoverScaffold";

/**
 * A native menu closes when the user clicks elsewhere, and the OS keeps that
 * press: the button under it never sees it. On Linux the release still
 * arrives, a few milliseconds after the menu closes. A release on another
 * button of the bar in that window is the click that closed the menu, so it
 * presses that button. Escape and clicks outside the bar deliver no release.
 */
export const HUD_MENU_REPLAY_WINDOW_MS = 400;

export function replayDismissingPress(
	trigger: Element,
	target: EventTarget = window,
	windowMs = HUD_MENU_REPLAY_WINDOW_MS,
) {
	const stop = () => {
		target.removeEventListener("pointerup", onRelease, { capture: true });
		clearTimeout(timer);
	};
	const onRelease = (event: Event) => {
		stop();
		const button = (event.target as Element | null)?.closest?.("button");
		if (!button || trigger.contains(button) || button.contains(trigger)) return;
		if (button.disabled || !button.closest("[data-hud-surface]")) return;
		button.click();
	};
	const timer = setTimeout(stop, windowMs);
	target.addEventListener("pointerup", onRelease, { capture: true });
	return stop;
}

/** How long to wait for a menu's devices or permission state before showing it anyway. */
export const HUD_MENU_READY_TIMEOUT_MS = 1000;
const COMPANION_GAP_PX = 8;

// Once the OS refuses a native menu (for example a compositor that closes popups
// from an unfocused window), use the in-app menu for the rest of the session.
let nativeHudMenusUnavailable = false;

// A native menu takes focus from the bar window while it is open. That blur is
// not the person leaving the bar, so nothing should close the menu for it.
let nativeHudMenusShowing = 0;

/** True while a native recording-bar menu is on screen. */
export function isNativeHudMenuShowing(): boolean {
	return nativeHudMenusShowing > 0;
}

export function canUseNativeHudMenus(): boolean {
	return (
		!nativeHudMenusUnavailable &&
		typeof window !== "undefined" &&
		typeof window.electronAPI?.hudOverlayShowMenu === "function"
	);
}

/** Test hook: lets tests start from a clean state. */
export function resetNativeHudMenuAvailability() {
	nativeHudMenusUnavailable = false;
}

interface HudMenuProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	trigger: ReactElement;
	items: HudMenuItem[];
	onSelect: (id: string) => void;
	/** False while the menu's contents are still loading (device lists, permission). */
	ready?: boolean;
	disabled?: boolean;
	align?: "start" | "center" | "end";
	label?: string;
	tooltip?: string;
	description?: string;
	/** Icons for the in-app fallback menu, keyed by item id. */
	icons?: Record<string, ReactNode>;
	/**
	 * Live content that a native menu cannot hold (a camera preview, a level meter).
	 * Shown beside the trigger while the menu is open; inside the in-app fallback menu.
	 */
	companion?: ReactNode;
}

/**
 * A recording-bar menu. By default it opens a native OS menu, which the OS
 * draws outside the bar window, so the window never needs to grow. If the OS
 * refuses native menus, it falls back to the in-app popover.
 */
export function HudMenu({
	open,
	onOpenChange,
	trigger,
	items,
	onSelect,
	ready = true,
	disabled = false,
	align = "center",
	label,
	tooltip,
	description,
	icons,
	companion,
}: HudMenuProps) {
	const [useFallback, setUseFallback] = useState(() => !canUseNativeHudMenus());
	const [readyWaitExpired, setReadyWaitExpired] = useState(false);
	const anchorRef = useRef<Element | null>(null);
	const [companionPosition, setCompanionPosition] = useState<{
		right: number;
		bottom: number;
	} | null>(null);
	const descriptionId = useId();
	const shownRef = useRef(false);
	const latest = useRef({ items, onSelect, onOpenChange });
	latest.current = { items, onSelect, onOpenChange };

	useEffect(() => {
		if (!open) {
			shownRef.current = false;
			setReadyWaitExpired(false);
		}
	}, [open]);

	useEffect(() => {
		if (!open || ready || useFallback) return;
		const timer = setTimeout(() => setReadyWaitExpired(true), HUD_MENU_READY_TIMEOUT_MS);
		return () => clearTimeout(timer);
	}, [open, ready, useFallback]);

	useEffect(() => {
		if (!open || useFallback || shownRef.current || !(ready || readyWaitExpired)) return;
		const anchor = anchorRef.current;
		const showMenu = window.electronAPI?.hudOverlayShowMenu;
		if (!anchor || typeof showMenu !== "function") return;
		// Another menu found native menus refused since this one mounted.
		if (nativeHudMenusUnavailable) {
			setUseFallback(true);
			return;
		}
		shownRef.current = true;
		const rect = anchor.getBoundingClientRect();
		const fallBack = () => {
			nativeHudMenusUnavailable = true;
			// The menu stays open and now renders in-app.
			setUseFallback(true);
		};
		nativeHudMenusShowing += 1;
		let settled = false;
		const settle = () => {
			if (settled) return;
			settled = true;
			nativeHudMenusShowing -= 1;
		};
		showMenu({
			anchor: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
			items: latest.current.items,
		}).then(
			(result: HudMenuResult) => {
				settle();
				if (result.status === "unavailable") {
					fallBack();
					return;
				}
				if (result.status === "dismissed") replayDismissingPress(anchor);
				if (result.status === "picked") latest.current.onSelect(result.id);
				latest.current.onOpenChange(false);
			},
			() => {
				settle();
				fallBack();
			},
		);
	}, [open, useFallback, ready, readyWaitExpired]);

	if (useFallback) {
		return (
			<HudPopover
				open={open}
				onOpenChange={(nextOpen) => {
					if (nextOpen && disabled) return;
					onOpenChange(nextOpen);
				}}
				trigger={trigger}
				align={align}
				label={label}
				tooltip={tooltip}
				description={description}
			>
				{companion ? (
					<div className="flex justify-center px-3 py-2">{companion}</div>
				) : null}
				{items.map((item, index) => {
					switch (item.kind) {
						case "separator":
							return (
								<div key={`separator-${index}`} className={menuStyles.divider} />
							);
						case "heading":
							return (
								<div key={`heading-${index}`} className={styles.ddLabel}>
									{item.label}
								</div>
							);
						default:
							return (
								<DropdownItem
									key={item.id}
									icon={icons?.[item.id] ?? null}
									selected={item.kind === "check" ? item.checked : undefined}
									disabled={item.enabled === false}
									onClick={() => {
										if (item.enabled === false) return;
										onSelect(item.id);
										onOpenChange(false);
									}}
								>
									{item.label}
								</DropdownItem>
							);
					}
				})}
			</HudPopover>
		);
	}

	const pressableTrigger = cloneElement(trigger, {
		onPress: (event: { target: Element }) => {
			if (disabled) return;
			anchorRef.current = event.target;
			if (!open) {
				const rect = event.target.getBoundingClientRect();
				// Up and to the left of the trigger: the native menu opens up and to the right.
				setCompanionPosition({
					right: window.innerWidth - rect.left + COMPANION_GAP_PX,
					bottom: window.innerHeight - rect.top + COMPANION_GAP_PX,
				});
			}
			onOpenChange(!open);
		},
		"aria-haspopup": "menu",
		"aria-expanded": open,
		...(description ? { "aria-describedby": descriptionId } : {}),
	} as Record<string, unknown>);

	return (
		<>
			{tooltip ? (
				<HudTooltip label={tooltip} suppressed={open}>
					{pressableTrigger}
				</HudTooltip>
			) : (
				pressableTrigger
			)}
			{description ? (
				<span id={descriptionId} className="sr-only">
					{description}
				</span>
			) : null}
			{open && companion && companionPosition && typeof document !== "undefined"
				? createPortal(
						<div
							className={`launch-theme ${menuStyles.companion}`}
							style={companionPosition}
							aria-hidden="true"
						>
							{companion}
						</div>,
						document.body,
					)
				: null}
		</>
	);
}
