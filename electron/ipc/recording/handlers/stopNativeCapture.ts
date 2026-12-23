import { windowsNativeCaptureActive } from "../../state";
import { saveAgentSteps } from "../agentSteps";
import { isLinuxPortalCaptureActive, stopLinuxPortalCapture } from "../linuxPortal";
import { stopMacCapture } from "./stopMacCapture";
import { stopWindowsCapture } from "./stopWindowsCapture";

export async function stopNativeCapture(mode: "initial" | "supplemental" = "initial") {
	const start = Date.now();
	console.log("[PERF:MAIN] Handler: stop-native-screen-recording: STARTED");
	try {
		if (process.platform === "win32" && windowsNativeCaptureActive)
			return await stopWindowsCapture();
		if (process.platform === "linux" && isLinuxPortalCaptureActive()) {
			try {
				const result = await stopLinuxPortalCapture(mode);
				if (result.success && result.path)
					await saveAgentSteps(result.path, { nativeStop: true });
				return result;
			} catch (error) {
				return {
					success: false,
					message: "Failed to stop Linux portal capture",
					error: String(error),
				};
			}
		}
		return await stopMacCapture();
	} finally {
		console.log(
			`[PERF:MAIN] Handler: stop-native-screen-recording: COMPLETED in ${Date.now() - start}ms`,
		);
	}
}
