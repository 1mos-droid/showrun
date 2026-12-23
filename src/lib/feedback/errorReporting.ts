import { ACCOUNTS_AVAILABLE } from "@/shared/onlineServices";
import type { AppErrorReport } from "../../../services/supabase/functions/_shared/appErrorReport";
import {
	beginAppOperation,
	collectFeedbackDiagnostics,
	recordAppDiagnostic,
	redactDiagnostic,
} from "./diagnostics";
import { openErrorIssue } from "./errorIssue";
import { submitExportErrorReport } from "./exportErrorReporting";

export async function buildErrorReport(
	error: string,
	context = "application",
	format: AppErrorReport["format"] = "unknown",
): Promise<AppErrorReport> {
	return {
		schemaVersion: 2,
		cloudPlan: "unknown",
		format,
		context,
		error: redactDiagnostic(error) || "Unknown error",
		logs: await collectFeedbackDiagnostics(),
	};
}

/**
 * This action is invoked only by a user's Report button click. Without a support service the
 * report opens on GitHub, where the person reads it and decides whether to submit it.
 */
export async function reportError(
	error: string,
	context = "application",
	format: AppErrorReport["format"] = "unknown",
	prepareReport = () => buildErrorReport(error, context, format),
): Promise<"sent" | "opened"> {
	const operation = beginAppOperation("feedback.report-error");
	try {
		operation.step("collect-diagnostics");
		if (!ACCOUNTS_AVAILABLE) {
			const report = await buildErrorReport(error, context, format);
			operation.step("open");
			await openErrorIssue(report.error, context, report.logs);
			operation.finish("succeeded");
			return "opened";
		}
		const report = await prepareReport();
		operation.step("submit");
		await submitExportErrorReport(report);
		operation.finish("succeeded");
	} catch (error) {
		operation.finish("failed");
		recordAppDiagnostic(`[report] submission failed context=${context}`, error);
		throw error;
	}
	recordAppDiagnostic(`[report] submission confirmed context=${context}`);
	return "sent";
}
