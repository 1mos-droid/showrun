import { join } from "node:path";
import { z } from "zod";

const axis = z.number().min(0).max(1);
const words = z.string().trim().min(1).max(250);
const target = z.union([
	words,
	z.strictObject({ cx: axis, cy: axis }),
	z.strictObject({ label: words, near: words.optional() }),
]);
const step = z.discriminatedUnion("action", [
	z.strictObject({ action: z.literal("click"), target }),
	z.strictObject({ action: z.literal("hover"), target }),
	z.strictObject({
		action: z.literal("drag"),
		target,
		to: target,
		durationMs: z.int().min(150).max(5000).default(900),
	}),
	z.strictObject({
		action: z.literal("type"),
		target,
		text: z
			.string()
			.min(1)
			.max(160)
			.refine((value) => !/\p{Cc}/u.test(value), "Demo text contains a control character"),
	}),
	z.strictObject({
		action: z.literal("select"),
		target: z.string().trim().min(1).max(250),
		value: z.string().max(160),
	}),
	z.strictObject({ action: z.literal("wait"), durationMs: z.int().min(50).max(15000) }),
	z.strictObject({ action: z.literal("scroll"), deltaY: z.int().min(-3000).max(3000) }),
	z.strictObject({
		action: z.literal("navigate"),
		path: z
			.string()
			.min(1)
			.max(2048)
			.regex(/^\/(?![\\/])/),
	}),
]);
// Showrun's built-in phones, as electron/phone/devices.ts lists them. A test keeps the two the same.
export const PHONE_IDS = [
	"compact-punch-hole",
	"large-punch-hole",
	"rounded-notch",
	"rounded-large-pill",
];

export function registerDemo({ tool, send, title, media, create, ProjectError }) {
	tool(
		"record_demo",
		"Record a silent 1280×720 walkthrough in a fresh hidden browser, or on a phone with device (one of Showrun's built-in phones: the page gets the phone's screen, safe areas, mobile user agent and touch; clicks are taps, drags are swipes with the finger held, and scroll swipes the page). Use a user-approved public HTTPS URL, or recordly:demo for an offline sample (#options, #sort, #search, #slider). Use CSS selectors, {label} with the visible text of a control (add near, some text beside it, when the page shows it more than once), or normalized {cx,cy}. Click custom dropdowns twice (trigger then item). select changes a native select by value. Same-origin navigation only. No sign-in, credentials, form submission, purchases or other consequential actions. Inputs are visible. Each action and actual press is timed from the recording clock. After opening the result use native edit_timeline auto_zoom without offset or click effects. Limit 3 minutes.",
		{
			title,
			url: z.union([
				z.literal("recordly:demo"),
				z
					.url({ protocol: /^https$/ })
					.max(2048)
					.refine((v) => {
						const u = new URL(v);
						return !u.username && !u.password && !u.port;
					}),
			]),
			steps: z.array(step).min(1).max(75),
			device: z
				.enum(PHONE_IDS)
				.optional()
				.describe(
					"A built-in phone to show the page on: compact-punch-hole and large-punch-hole look like Android, rounded-notch and rounded-large-pill like iOS. Leave out for a desktop browser.",
				),
		},
		async ({ title, ...script }) => {
			const { file, durationMs, actions } = await send({ kind: "demo", script });
			if (
				!/^demo-[0-9a-f-]{36}\.mp4$/.test(file) ||
				!Number.isSafeInteger(durationMs) ||
				durationMs < 1
			)
				throw new ProjectError("Invalid demo result");
			try {
				const project = await create(join(media, file), durationMs, title, undefined, {
					timedPointer: true,
					phone: Boolean(script.device),
				});
				return { ...project, file, durationMs, actions };
			} catch {
				throw new ProjectError(
					`Recording saved. Use import_video with file ${file}, durationMs ${durationMs} and an unused title. Then use save_edited_copy with changes {"cursorSmoothing":0} to preserve the timed pointer.`,
				);
			}
		},
		false,
	);
}
