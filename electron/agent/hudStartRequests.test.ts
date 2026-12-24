import { describe, expect, it, vi } from "vitest";
import {
	createHudStartRequests,
	HUD_START_REQUEST_LIFETIME_MS,
	START_RECORDING_FROM_AGENT_CHANNEL,
} from "./hudStartRequests";

function contents(id: number) {
	let onDestroyed: (() => void) | undefined;
	const hud = {
		id,
		destroyed: false,
		isDestroyed: () => hud.destroyed,
		send: vi.fn(),
		once: vi.fn((_event: "destroyed", listener: () => void) => {
			onDestroyed = listener;
		}),
		destroy() {
			hud.destroyed = true;
			onDestroyed?.();
		},
	};
	return hud;
}

function setup() {
	let current: ReturnType<typeof contents> | null = null;
	let time = 1_000;
	const openHud = vi.fn();
	const requests = createHudStartRequests({
		getHudContents: () => current,
		openHud,
		now: () => time,
	});
	return {
		requests,
		openHud,
		setHud: (hud: ReturnType<typeof contents> | null) => {
			current = hud;
		},
		advance: (ms: number) => {
			time += ms;
		},
	};
}

describe("agent start requests", () => {
	it("opens a closed bar and starts once its recorder listens", () => {
		const { requests, openHud, setHud } = setup();
		requests.request({ withoutPerson: true });
		expect(openHud).toHaveBeenCalledOnce();
		const hud = contents(1);
		setHud(hud);
		expect(requests.listenerReady(hud)).toEqual({ withoutPerson: true });
		// The request is used once.
		expect(requests.listenerReady(hud)).toBeNull();
		expect(hud.send).not.toHaveBeenCalled();
	});

	it("sends straight to a bar that already listens", () => {
		const { requests, openHud, setHud } = setup();
		const hud = contents(1);
		setHud(hud);
		requests.listenerReady(hud);
		requests.request({ withoutPerson: true });
		expect(hud.send).toHaveBeenCalledWith(START_RECORDING_FROM_AGENT_CHANNEL, {
			withoutPerson: true,
		});
		expect(openHud).not.toHaveBeenCalled();
	});

	it("waits for a reopened bar after the previous one closed", () => {
		const { requests, openHud, setHud } = setup();
		const first = contents(1);
		setHud(first);
		requests.listenerReady(first);
		first.destroy();
		setHud(null);
		requests.request();
		expect(openHud).toHaveBeenCalledOnce();
		const second = contents(2);
		setHud(second);
		expect(requests.listenerReady(second)).toEqual({});
	});

	it("drops expired, cancelled and foreign requests", () => {
		const { requests, setHud, advance } = setup();
		const hud = contents(1);
		requests.request();
		advance(HUD_START_REQUEST_LIFETIME_MS + 1);
		setHud(hud);
		expect(requests.listenerReady(hud)).toBeNull();

		setHud(null);
		requests.request();
		requests.cancel();
		const next = contents(2);
		setHud(next);
		expect(requests.listenerReady(next)).toBeNull();

		// Only the current bar can claim a request.
		next.destroy();
		const third = contents(3);
		setHud(third);
		requests.request();
		expect(requests.listenerReady(contents(4))).toBeNull();
		expect(requests.listenerReady(third)).toEqual({});
	});
});
