import { toast } from "@/components/ui/toast";
import { SHOWRUN_ISSUES_URL } from "@/lib/feedback/errorIssue";

export { SHOWRUN_ISSUES_URL as RECORDLY_ISSUES_URL } from "@/lib/feedback/errorIssue";

/** Without an account service, feedback goes to Showrun's issues on GitHub. */
export function openFeedbackIssues(errorMessage: string) {
	return openExternalLink(SHOWRUN_ISSUES_URL, errorMessage);
}

export async function openExternalLink(url: string, errorMessage: string) {
	try {
		const result = await window.electronAPI.openExternalUrl(url);
		if (!result.success) {
			toast.error(result.error || errorMessage);
		}
	} catch (error) {
		toast.error(`${errorMessage} ${String(error)}`);
	}
}
