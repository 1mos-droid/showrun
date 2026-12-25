import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { PHONE_IDS } from "./devices";
import type { LivePhone } from "./livePhone";
import { PHONE_SCREEN } from "./phoneDesktop";

// A built-in phone for agents: a tool to open a page on it, a tool to close
// it, and in between every other tool works on the phone.

export const OPEN_PHONE = "open_phone";
export const CLOSE_PHONE = "close_phone";

export function describePhone(about: NonNullable<ReturnType<LivePhone["about"]>>) {
	const { phone, url } = about;
	return `The "${phone.name}" phone shows ${url}, ${phone.width}x${phone.height}. The user doesn't see it and can go on working.
From now on every tool works on the phone, until you call ${CLOSE_PHONE}. Take a screenshot to see it.
- Your pointer is a finger: click taps, a right click is a long press, drag keeps the finger down, and scroll swipes the page.
- type_text puts letters in the field you tapped, as the phone's keyboard would.
- Record it with start_recording and screen "${PHONE_SCREEN}"; there is nothing else to choose. A finished take opens in the user's Showrun.
- Like record_demo, it opens public HTTPS pages only, sends nothing but page requests, and can't sign in.`;
}

export function registerPhoneTools(
	server: McpServer,
	phone: LivePhone,
	act: (
		work: () => Promise<string>,
	) => Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>,
) {
	server.registerTool(
		OPEN_PHONE,
		{
			description: `Opens a public HTTPS page the user agreed to, or recordly:demo, on one of Showrun's built-in phones, with its screen, mobile browser and touch. Every tool then works on the phone, start_recording too, until ${CLOSE_PHONE}.`,
			inputSchema: {
				url: z.string().trim().min(1).max(2048),
				device: z
					.enum(PHONE_IDS as [string, ...string[]])
					.describe(
						"compact-punch-hole and large-punch-hole look like Android, rounded-notch and rounded-large-pill like iOS",
					),
			},
		},
		({ url, device }) =>
			act(async () => {
				const opened = await phone.open(url, device);
				return describePhone({ phone: opened.phone, url: opened.url });
			}),
	);
	server.registerTool(
		CLOSE_PHONE,
		{
			description:
				"Closes the built-in phone and its page. The tools work on the user's own screen again. Stop a recording first.",
		},
		() =>
			act(async () =>
				(await phone.close())
					? "The phone is closed. The tools work on the user's own screen again."
					: "There is no phone open.",
			),
	);
}
