import { getActiveLocale } from "@/i18n/runtime";

const twoDigits = (value: number) => String(value).padStart(2, "0");

/** A moment as "1:05", or as "1:02:05" once hours are over. */
export function formatClock(ms: number): string {
	const seconds = Math.max(0, Math.floor(ms / 1000));
	const minutes = Math.floor(seconds / 60);
	const rest = twoDigits(seconds % 60);
	return minutes < 60
		? `${minutes}:${rest}`
		: `${Math.floor(minutes / 60)}:${twoDigits(minutes % 60)}:${rest}`;
}

/** How long something is, as "3.4 sec" or "1:05". */
export function sayDuration(ms: number, locale: string = getActiveLocale()): string {
	if (ms >= 59_950) return formatClock(ms + 500);
	return new Intl.NumberFormat(locale, {
		style: "unit",
		unit: "second",
		unitDisplay: "short",
		maximumFractionDigits: ms < 9950 ? 1 : 0,
	}).format(ms / 1000);
}
