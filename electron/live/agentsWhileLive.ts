import type { AgentDesktop } from "../agent/electronDesktop";
import { type Call, CLOSE, failedCall, OPEN } from "../hiddenScreen/tools";
import { CLOSE_PHONE, OPEN_PHONE } from "../phone/phoneTools";

// While someone is live, other people see their screen. An agent must neither
// touch it nor look at it then, but may work where nobody sees it.

const PROBLEM = `The user is live: other people see their screen now. This did nothing. Work where nobody sees it, with ${OPEN} or ${OPEN_PHONE}, or wait until the user is done.`;

/** They neither touch the user's screen nor show anything of it. */
const HARMLESS = [
	OPEN,
	CLOSE,
	OPEN_PHONE,
	CLOSE_PHONE,
	"recording_status",
	"recording_steps",
	"draft_film",
	"film_status",
];
/** Even with a phone open, these work on the user's own screen. */
const ALWAYS_ON_THE_SCREEN = ["shoot_again", "shoot_answer"];

/** The answer to a call that has to wait, or null for one that may go on. */
export function refuseWhileLive(body: unknown, isPhoneOpen: boolean): string | null {
	const call = (body ?? {}) as Call;
	const name = String(call.params?.name);
	if (call.method !== "tools/call" || HARMLESS.includes(name)) return null;
	if (isPhoneOpen && !ALWAYS_ON_THE_SCREEN.includes(name)) return null;
	return failedCall(call, PROBLEM);
}

/** Stops steps that were already going on when the user went live. */
export function untouchedWhileLive(desktop: AgentDesktop, isLive: () => boolean): AgentDesktop {
	return new Proxy(desktop, {
		get(target, key) {
			const value = Reflect.get(target, key, target);
			if (typeof value !== "function" || key === "close") return value;
			return (...given: unknown[]) => {
				if (isLive()) return Promise.reject(new Error(PROBLEM));
				return value.apply(target, given);
			};
		},
	});
}
