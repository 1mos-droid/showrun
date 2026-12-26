import { describe, expect, it } from "vitest";
import type { CursorTelemetryPoint } from "@/components/video-editor/types";
import { computeCameraTransform } from "@/components/video-editor/videoPlayback/cameraTransform";
import { createCursorFollowCameraState } from "@/components/video-editor/videoPlayback/cursorFollowCamera";
import { createSpringState } from "@/components/video-editor/videoPlayback/motionSmoothing";
import { resolveSceneZoomTarget } from "@/components/video-editor/videoPlayback/sceneMotion";
import { computeRegionStrength } from "@/components/video-editor/videoPlayback/zoomRegionUtils";
import { LivePointer } from "./livePointer";
import { LiveZoom, type LiveZoomPace, REST_MS, type ZoomPoint } from "./liveZoom";

const PACE: LiveZoomPace = {
	zoomInDurationMs: 100,
	zoomOutDurationMs: 285.7,
	leadMs: 0,
	zoomsOnClick: true,
};
const FRAME_MS = 1000 / 30;
const HERE = { cx: 0.3, cy: 0.7 };

const click = (timeMs: number, place = HERE): ZoomPoint => ({
	...place,
	timeMs,
	interactionType: "click",
	mouseButton: 1,
});
const release = (timeMs: number, place = HERE): ZoomPoint => ({
	...place,
	timeMs,
	interactionType: "mouseup",
	mouseButton: 1,
});
const move = (timeMs: number, cx: number, cy: number): ZoomPoint => ({
	timeMs,
	cx,
	cy,
	interactionType: "move",
});
const shortcut = (timeMs: number, place = HERE): ZoomPoint => ({
	...place,
	timeMs,
	interactionType: "manual-zoom",
});

/** Draws thirty pictures a second, and tells how close the camera is in each. */
function film(pace: Partial<LiveZoomPace> = {}) {
	const settings = { ...PACE, ...pace };
	const zoom = new LiveZoom(settings);
	let timeMs = 0;
	const strengthAt = (ms: number) => {
		const [region] = zoom.at(ms);
		return region ? computeRegionStrength(region, ms, settings) : 0;
	};
	return {
		zoom,
		/** Draws until then, with the events in between. */
		until(endMs: number, events: ZoomPoint[] = []) {
			const waiting = [...events];
			const seen: { timeMs: number; strength: number }[] = [];
			for (; timeMs <= endMs; timeMs += FRAME_MS) {
				while (waiting.length && waiting[0].timeMs <= timeMs + settings.leadMs) {
					zoom.add(waiting[0]);
					waiting.shift();
				}
				seen.push({ timeMs, strength: strengthAt(timeMs) });
			}
			const strengths = seen.map(({ strength }) => strength);
			return { seen, last: strengths[strengths.length - 1], most: Math.max(...strengths) };
		},
	};
}

describe("the zoom of a live picture", () => {
	it("goes closer right after a click, and back 2 seconds after the last one", () => {
		const { seen } = film().until(5000, [click(500), release(600), click(1500), release(1550)]);
		const first = seen.find(({ strength }) => strength > 0.01);
		expect(first?.timeMs).toBeGreaterThan(500);
		expect(first?.timeMs).toBeLessThan(600);
		const inFrom = seen.find(({ strength }) => strength > 0.99);
		expect(inFrom?.timeMs).toBeLessThan(1400);
		const isClose = seen.filter(({ strength }) => strength > 0.99);
		expect(isClose[isClose.length - 1].timeMs).toBeGreaterThan(1550 + REST_MS - FRAME_MS);
		expect(isClose[isClose.length - 1].timeMs).toBeLessThan(1550 + REST_MS + 100);
		expect(seen[seen.length - 1].strength).toBe(0);
	});

	it("doesn't stay for a pointer that only moves after a click", () => {
		const moves = Array.from({ length: 40 }, (_, i) => move(600 + i * 100, 0.3 + i / 100, 0.7));
		const { last } = film().until(4500, [click(500), release(550), ...moves]);
		expect(last).toBe(0);
	});

	it("stays with something that is dragged", () => {
		const moves = Array.from({ length: 40 }, (_, i) => move(600 + i * 100, 0.3 + i / 100, 0.7));
		const live = film();
		expect(live.until(4600, [click(500), ...moves]).last).toBe(1);
		expect(live.until(9000, [release(4620)]).last).toBe(0);
	});

	it("comes back even if nobody tells that a button came up", () => {
		expect(film().until(20_000, [click(500)]).last).toBe(0);
	});

	it("goes in and out with the shortcut", () => {
		const live = film();
		expect(live.until(1900, [shortcut(500)]).last).toBe(1);
		const { seen } = live.until(3500, [shortcut(2000)]);
		expect(seen.find(({ timeMs }) => timeMs > 2100)?.strength).toBeLessThan(0.95);
		expect(seen[seen.length - 1].strength).toBe(0);
	});

	it("stays while someone points at things after the shortcut, and not much longer", () => {
		const moves = Array.from({ length: 50 }, (_, i) =>
			move(600 + i * 100, 0.3 + (i % 10) / 50, 0.7),
		);
		const live = film();
		expect(live.until(5500, [shortcut(500), ...moves]).last).toBe(1);
		// A hand that only trembles is at rest.
		const trembling = Array.from({ length: 60 }, (_, i) =>
			move(5600 + i * 100, 0.48 + (i % 2) / 500, 0.7),
		);
		expect(live.until(9500, trembling).last).toBe(0);
	});

	it("goes in with the shortcut only, if clicks shouldn't", () => {
		const live = film({ zoomsOnClick: false });
		expect(live.until(2000, [click(500), release(600)]).most).toBe(0);
		expect(live.until(5400, [shortcut(2100), click(3900), release(3950)]).last).toBe(1);
	});

	it("sets off before a click when the picture is late", () => {
		const { seen } = film({ leadMs: 700 }).until(5000, [click(1500), release(1600)]);
		const first = seen.find(({ strength }) => strength > 0.01);
		expect(first?.timeMs).toBeGreaterThan(800);
		expect(first?.timeMs).toBeLessThan(900);
		const isClose = seen.filter(({ strength }) => strength > 0.99);
		expect(isClose[isClose.length - 1].timeMs).toBeGreaterThan(1600 + REST_MS - FRAME_MS);
		expect(seen[seen.length - 1].strength).toBe(0);
	});

	it("stays close when the picture was held, and starts to rest from there", () => {
		const { zoom, until } = film();
		expect(until(2000, [click(500), release(600)]).last).toBe(1);
		zoom.goOn(20_000);
		expect(zoom.at(20_000 + REST_MS - 100)).toHaveLength(1);
		expect(zoom.at(20_000 + REST_MS + 2000)).toHaveLength(0);
	});
});

/** A row of numbers that looks random and is always the same. */
function dice(seed: number) {
	let state = seed;
	return () => {
		state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
		return state / 2_147_483_648;
	};
}

/** Someone who clicks, drags, points and presses the shortcut as it comes. */
function randomEvents(seed: number, untilMs: number) {
	const next = dice(seed);
	const events: ZoomPoint[] = [];
	let place = { cx: next(), cy: next() };
	for (let timeMs = 300; timeMs < untilMs; timeMs += 20 + next() ** 3 * 4000) {
		const kind = next();
		if (kind < 0.35) {
			for (let step = 0; step < 6; step++, timeMs += 16) {
				place = {
					cx: Math.min(1, Math.max(0, place.cx + (next() - 0.5) * 0.2)),
					cy: Math.min(1, Math.max(0, place.cy + (next() - 0.5) * 0.2)),
				};
				events.push(move(timeMs, place.cx, place.cy));
			}
		} else if (kind < 0.85) {
			place = next() < 0.5 ? place : { cx: next(), cy: next() };
			events.push(click(timeMs, place));
			timeMs += 60;
			// Now and then the news of the release is lost.
			if (next() < 0.95) events.push(release(timeMs, place));
		} else events.push(shortcut(timeMs, place));
	}
	return events;
}

describe.each([
	["at once", PACE],
	["late, for OBS", { ...PACE, zoomInDurationMs: 200, leadMs: 700 }],
])("the camera of a live picture that is shown %s", (_, pace) => {
	const stageSize = { width: 1920, height: 1080 };
	const baseMask = { x: 192, y: 108, width: 1536, height: 864 };

	it.each(
		Array.from({ length: 25 }, (_, index) => index + 1),
	)("never jumps, never leaves the picture and always comes back (%i)", (seed) => {
		const endMs = 60_000;
		const events = randomEvents(seed, endMs);
		const last = Math.max(...events.map(({ timeMs }) => timeMs));
		const next = dice(seed + 1000);
		const zoom = new LiveZoom(pace);
		const pointer = new LivePointer(0);
		const cursorFollowCamera = createCursorFollowCameraState();
		const springs = {
			springScale: createSpringState(1),
			springX: createSpringState(0),
			springY: createSpringState(0),
		};
		let before = { scale: 1, x: 0, y: 0 };
		let beforeMs = 0;
		let closest = 1;
		for (let timeMs = 0; timeMs < last + 20_000; ) {
			while (events.length && events[0].timeMs <= timeMs + pace.leadMs) {
				const [{ timeMs: atMs, ...point }] = events.splice(0, 1);
				zoom.add({ ...point, timeMs: atMs });
				pointer.add([{ ...point, atMs }]);
			}
			const cursorTelemetry: CursorTelemetryPoint[] = pointer.at(timeMs);
			const target = resolveSceneZoomTarget({
				...pace,
				zoomRegions: zoom.at(timeMs),
				timeMs,
				connectZooms: true,
				cursorTelemetry,
				cursorFollowCamera,
			});
			const now = computeCameraTransform({
				target,
				stageSize,
				baseMask,
				...springs,
				deltaMs: timeMs - beforeMs,
				zoomSmoothness: 0.5,
			});
			// Measured in the slowest part of a plain zoom, 30 pictures a second show 0.2.
			const pictures = Math.max(1, (timeMs - beforeMs) / FRAME_MS);
			expect(Math.abs(now.scale - before.scale) / pictures).toBeLessThan(0.21);
			expect(Math.abs(now.x - before.x) / pictures).toBeLessThan(stageSize.width * 0.21);
			expect(Math.abs(now.y - before.y) / pictures).toBeLessThan(stageSize.height * 0.21);
			// The camera's picture is a part of the whole one.
			expect(now.scale).toBeGreaterThanOrEqual(1);
			expect(now.x).toBeLessThanOrEqual(0.5);
			expect(now.y).toBeLessThanOrEqual(0.5);
			expect(now.x + stageSize.width * now.scale).toBeGreaterThan(stageSize.width - 0.5);
			expect(now.y + stageSize.height * now.scale).toBeGreaterThan(stageSize.height - 0.5);
			closest = Math.max(closest, now.scale);
			before = now;
			beforeMs = timeMs;
			// Now and then a slow computer leaves some pictures out.
			timeMs += next() < 0.97 ? FRAME_MS : 200;
		}
		expect(closest).toBeGreaterThan(1.7);
		expect(before).toMatchObject({ scale: 1, x: 0, y: 0 });
	});
});
