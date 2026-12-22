import { describe, expect, it, vi } from "vitest";
import { type CaptionCue, DEFAULT_AUTO_CAPTION_SETTINGS } from "@/components/video-editor/types";
import { renderCaptions } from "./captionRenderer";

const prepare = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/components/video-editor/captionLayout", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/components/video-editor/captionLayout")>();
	return {
		...actual,
		prepareCaptionLayout: (...args: Parameters<typeof actual.prepareCaptionLayout>) => {
			prepare.calls += 1;
			return actual.prepareCaptionLayout(...args);
		},
	};
});

const cues: CaptionCue[] = [
	{
		id: "a",
		startMs: 0,
		endMs: 1200,
		text: "hello world",
		words: [
			{ text: "hello", startMs: 80, endMs: 300 },
			{ text: "world", startMs: 600, endMs: 1000, leadingSpace: true },
		],
	},
	{ id: "b", startMs: 1400, endMs: 2000, text: "next phrase" },
];

/** A 2D context that records drawn text and counts measurements. */
function recordingContext() {
	const drawn: string[] = [];
	const measureText = vi.fn((text: string) => ({ width: text.length * 10 }) as TextMetrics);
	const target: Record<string | symbol, unknown> = {
		font: "",
		measureText,
		fillText: (text: string) => drawn.push(text),
		strokeText: () => undefined,
		createLinearGradient: () => ({ addColorStop: () => undefined }),
	};
	const ctx = new Proxy(target, {
		get: (object, key) => (key in object ? object[key] : () => undefined),
		set: (object, key, value) => {
			object[key] = value;
			return true;
		},
	}) as unknown as CanvasRenderingContext2D;
	return { ctx, drawn, measureText };
}

describe("export captions", () => {
	it("lays captions out once per export, not once per frame", () => {
		const settings = {
			...DEFAULT_AUTO_CAPTION_SETTINGS,
			enabled: true,
			style: "classic" as const,
		};
		const { ctx, drawn, measureText } = recordingContext();
		prepare.calls = 0;
		renderCaptions(ctx, cues, settings, 1920, 1080, 700);
		expect(measureText).toHaveBeenCalled();
		const firstFrame = [...drawn];
		expect(firstFrame.join(" ")).toContain("hello");

		drawn.length = 0;
		for (let timeMs = 0; timeMs < 2000; timeMs += 1000 / 60) {
			renderCaptions(ctx, cues, settings, 1920, 1080, timeMs);
		}
		expect(drawn.join(" ")).toContain("next");
		expect(prepare.calls).toBe(1);

		drawn.length = 0;
		renderCaptions(ctx, cues, settings, 1920, 1080, 700);
		expect(drawn).toEqual(firstFrame);
	});

	it("lays out again when the output width changes", () => {
		const settings = {
			...DEFAULT_AUTO_CAPTION_SETTINGS,
			enabled: true,
			style: "classic" as const,
		};
		const { ctx } = recordingContext();
		renderCaptions(ctx, cues, settings, 1920, 1080, 700);
		prepare.calls = 0;
		renderCaptions(ctx, cues, settings, 1280, 720, 700);
		renderCaptions(ctx, cues, settings, 1280, 720, 800);
		expect(prepare.calls).toBe(1);
	});
});
