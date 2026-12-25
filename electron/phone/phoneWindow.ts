import type { WebContents } from "electron";
import { browserIdentity, type PhoneDevice } from "./devices";

/** Makes a hidden browser a phone: its screen, its touch, its name and its safe areas. */
export async function becomePhone(wc: WebContents, phone: PhoneDevice) {
	const send = (method: string, params: object) => wc.debugger.sendCommand(method, params);
	await send("Emulation.setDeviceMetricsOverride", {
		width: phone.width,
		height: phone.height,
		deviceScaleFactor: phone.ratio,
		mobile: true,
		screenOrientation: { type: "portraitPrimary", angle: 0 },
	});
	await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
	await send(
		"Emulation.setUserAgentOverride",
		browserIdentity(phone.style, process.versions.chrome.split(".")[0]),
	);
	await send("Emulation.setSafeAreaInsetsOverride", {
		insets: { top: phone.safeArea.top, bottom: phone.safeArea.bottom, left: 0, right: 0 },
	});
}
