import { expect, test } from "@playwright/test";

type Page = {
	loudRangeMs(format: string): Promise<{ durationMs: number; start: number; end: number }>;
};

for (const format of ["webm", "mp4", "wav"]) {
	test(`draws the waveform of ${format} audio without loading the whole file`, async ({
		page,
	}) => {
		// The fallback for media that cannot be streamed needs all of it in memory.
		await page.addInitScript(() => {
			AudioContext.prototype.decodeAudioData = () => {
				throw new Error("The whole file was decoded");
			};
		});
		await page.goto("/tests/ui/waveform-streaming.html");
		await expect(page.locator("body")).toHaveAttribute("data-ready", "true");

		const loud = await page.evaluate(
			(value) => (window as unknown as Page).loudRangeMs(value),
			format,
		);
		expect(Math.abs(loud.durationMs - 4000)).toBeLessThan(30);
		expect(Math.abs(loud.start - 1000)).toBeLessThan(30);
		expect(Math.abs(loud.end - 2000)).toBeLessThan(30);
	});
}
