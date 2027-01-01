import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { HiddenScreen } from "./hiddenScreen";
import { OWN_SCREEN_VARIABLES, type ScreenSize } from "./virtualScreen";

// The hidden screen for agents: a tool to open it, a tool to close it, and the
// rule for which calls go there in between.

export const OPEN = "open_hidden_screen";
export const CLOSE = "close_hidden_screen";

export const LOST = `The hidden screen has ended, with the apps on it, and this did nothing. Call ${OPEN} for a new one, or ${CLOSE} to go back to the user's own screen.`;

/** Plain words need no quotes. */
const quoted = (value: string) => (/^[\w./:-]+$/.test(value) ? value : `'${value}'`);

export function describeOpen(env: Record<string, string>, { width, height }: ScreenSize) {
	const unset = OWN_SCREEN_VARIABLES.map((name) => `-u ${name}`).join(" ");
	const set = Object.entries(env)
		.map(([name, value]) => `${name}=${quoted(value)}`)
		.join(" ");
	return `The hidden screen is open, ${width}x${height}. The user doesn't see it and can go on working.
Start the app to record there yourself, in the background, with this in front of its command:
env ${unset} ${set}
From now on every tool works on the hidden screen, until you call ${CLOSE}. Take a screenshot to see it.
- An app that is already open for the user may only show a new window there, on their screen. Give it a profile of its own, or put "dbus-run-session" in front of its command.
- The screen is empty apart from what you start. Record the app's window, or make it fill the screen.
- Sound isn't recorded there, because it would be the user's.
- A finished recording opens in the user's Showrun.`;
}

export function registerHiddenScreenTools(
	server: McpServer,
	screen: HiddenScreen,
	act: (
		work: () => Promise<string>,
	) => Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>,
) {
	server.registerTool(
		OPEN,
		{
			description:
				"Opens a second screen that the user doesn't see, to record a clean demo while they keep working: no messages popping up, and nobody else moves the mouse. Every tool works there until close_hidden_screen. You start the app to record there yourself, with the variables that this returns.",
			inputSchema: {
				width: z.number().int().min(640).max(3840).optional(),
				height: z.number().int().min(480).max(2160).optional(),
			},
		},
		({ width = 1600, height = 1000 }) =>
			act(async () => {
				const { env, size } = await screen.open({ width, height });
				return describeOpen(env, size);
			}),
	);
	server.registerTool(
		CLOSE,
		{
			description:
				"Closes the hidden screen with everything on it. The tools work on the user's own screen again. Stop a recording first.",
		},
		() =>
			act(async () =>
				(await screen.close())
					? "The hidden screen is closed. The tools work on the user's own screen again."
					: "There is no hidden screen.",
			),
	);
}

export type Call = { id?: unknown; method?: unknown; params?: { name?: unknown } };

/** Films are made in files, whichever screen the agent works on. */
const ON_NO_SCREEN = ["draft_film", "film_pictures", "make_film", "film_status"];

/** Whether this request is for the hidden screen: every tool, apart from those above. */
export function belongsThere(body: unknown, screen: HiddenScreen): body is Call {
	if (screen.state() === "closed") return false;
	const { method, params } = (body ?? {}) as Call;
	const name = String(params?.name);
	return method === "tools/call" && ![OPEN, CLOSE, ...ON_NO_SCREEN].includes(name);
}

/** What a call gets that finds no screen. */
export const failedCall = ({ id }: Call, problem: string) =>
	JSON.stringify({
		jsonrpc: "2.0",
		id,
		result: { isError: true, content: [{ type: "text", text: problem }] },
	});
