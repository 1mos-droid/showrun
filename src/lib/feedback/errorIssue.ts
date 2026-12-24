import packageInfo from "../../../package.json";
import { copyTextToClipboard } from "../clipboard";

export const SHOWRUN_ISSUES_URL = "https://github.com/1mos-droid/showrun/issues";

/** Windows opens at most 2,081 characters, and percent-encoding can triple the text. */
const MAX_ISSUE_URL_LENGTH = 2_000;
/** GitHub accepts 65,536 characters in an issue. Leave room for what the person adds. */
const MAX_LOG_CHARACTERS = 30_000;

/** A report the person reads, changes and submits on GitHub. It holds no log. */
export function errorIssueUrl(error: string, context: string): string {
	const title = `Error: ${error.split("\n")[0].slice(0, 80)}`;
	const build = (text: string) => {
		const body = [
			"What were you doing when it happened?",
			"",
			"",
			"```",
			text,
			"```",
			`Showrun ${packageInfo.version}, ${navigator.platform}, ${context}`,
			"",
			"The diagnostic log is on your clipboard. Paste it here if you want to share it.",
		].join("\n");
		return `${SHOWRUN_ISSUES_URL}/new?${new URLSearchParams({ title, body })}`;
	};
	let text = error;
	let url = build(text);
	while (url.length > MAX_ISSUE_URL_LENGTH && text.length > 1) {
		text = `${text.slice(0, Math.floor(text.length * 0.8) - 1)}…`;
		url = build(text);
	}
	return url;
}

/** The end of the log is what led to the error, so a long one keeps its end. */
export function errorIssueLog(diagnostics: string): string {
	return diagnostics.length > MAX_LOG_CHARACTERS
		? `…${diagnostics.slice(1 - MAX_LOG_CHARACTERS)}`
		: diagnostics;
}

/** Opens the prefilled report in the browser. Nothing is published until it is submitted there. */
export async function openErrorIssue(error: string, context: string, diagnostics: string) {
	await copyTextToClipboard(errorIssueLog(diagnostics)).catch(() => {
		// The report still opens. The log is an extra.
	});
	const result = await window.electronAPI.openExternalUrl(errorIssueUrl(error, context));
	if (!result.success) throw new Error(result.error || "Could not open the report.");
}
