export type ReturnPageState = "auth-received" | "auth-error" | "billing-return";
export function renderReturnPage(
	state: ReturnPageState,
	protocol?: "showrun" | "showrun-dev",
	theme?: "system" | "light" | "dark",
): string;
