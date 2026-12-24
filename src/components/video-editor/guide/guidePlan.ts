import type { AgentStep, AgentStepBox, AgentStepPoint } from "../../../shared/agentSteps";
import { describeStep, type Words } from "../../../shared/stepWords";
import { activeMasks } from "../annotations/scene";
import { shownAt, sourceSpan } from "../reshoot/mapClips";
import { eventOf, isAct } from "../reshoot/matchSteps";
import { placeOf, toRecording } from "../reshoot/places";
import type { Span } from "../reshoot/spans";
import { chaptersOf } from "../steps/chapters";
import { type AnnotationRegion, type ClipRegion, type CropRegion, sortClipRegions } from "../types";

// A guide says in words and pictures what the finished video shows. Whatever
// was cut out isn't in it, and what is blurred there is never written down.

export type GuidePicture = {
	/** When the finished video shows it. */
	atMs: number;
	/** What to mark in it, as fractions of the recording. */
	mark?: AgentStepBox;
	/** Where a drag goes. */
	to?: AgentStepPoint;
};
export type GuideStep = { id: string; text: string; note?: string; picture?: GuidePicture };
export type GuideSection = { id: string; title?: string; steps: GuideStep[] };
export type GuidePlan = {
	title: string;
	sections: GuideSection[];
	/** How it looks in the end. Missing when the last step's picture shows that already. */
	result?: GuidePicture;
};

type Input = {
	title: string;
	steps: readonly AgentStep[];
	clips: readonly ClipRegion[];
	annotations: readonly AnnotationRegion[];
	crop: CropRegion;
	t: Words;
};

/** Right before a click, the picture still shows what is clicked. */
const BEFORE_MS = 20;
/** How long an app may need to show the last letters that were typed. */
const TYPED_MS = 400;
/** The video's last picture, a moment before its end. */
const LAST_MS = 60;
/** So little time after a picture, the video's last one looks the same. */
const SAME_MS = 1500;
/** A blur that hides this much of a word hides the word. */
const HIDDEN_SHARE = 0.2;

type Shown = Span & { step: AgentStep };

/** When the finished video shows a step for the first time, or null when it doesn't. */
function whenShown(span: Span, clips: readonly ClipRegion[]): Span | null {
	for (const clip of clips) {
		const source = sourceSpan(clip);
		if (span.startMs >= source.endMs || span.endMs < source.startMs) continue;
		return {
			startMs: shownAt(clip, Math.max(span.startMs, source.startMs)),
			endMs: shownAt(clip, Math.min(span.endMs, source.endMs)),
		};
	}
	return null;
}

/** Whether a blur covers a place in the recording at one of these moments. */
function isHidden(
	place: AgentStepBox | undefined,
	moments: readonly number[],
	{ annotations, crop }: Pick<Input, "annotations" | "crop">,
): boolean {
	if (!place) return false;
	const { x, y, width, height } = place;
	return moments.some((ms) =>
		activeMasks(annotations, ms).some((mask) => {
			const blur = toRecording(mask, crop);
			const left = Math.max(x, blur.x);
			const top = Math.max(y, blur.y);
			const across = Math.min(x + width, blur.x + blur.width) - left;
			const down = Math.min(y + height, blur.y + blur.height) - top;
			if (across < 0 || down < 0) return false;
			return across * down >= HIDDEN_SHARE * width * height;
		}),
	);
}

const isAtSamePlace = (a: AgentStep, b: AgentStep | undefined) =>
	Boolean(a.at && b?.at) &&
	Math.hypot((a.at?.cx ?? 0) - (b?.at?.cx ?? 1), (a.at?.cy ?? 0) - (b?.at?.cy ?? 1)) < 0.02;

/** Says what to do. Without a name for it, the mark in the picture shows where. */
function sayStep(step: AgentStep, t: Words): string {
	if (step.label || !step.at) return describeStep(step, t);
	if (step.action === "drag") return t("guide.drag", "Drag from the marked place");
	if (step.action === "move") return t("guide.move", "Point at the marked place");
	if (step.action !== "click") return describeStep(step, t);
	const { button = "left", count = 1 } = step;
	if (button === "right") return t("guide.rightClick", "Right-click the marked place");
	if (button === "middle") return t("guide.middleClick", "Middle-click the marked place");
	return count > 1
		? t("guide.doubleClick", "Double-click the marked place")
		: t("guide.click", "Click the marked place");
}

/** Steps on something that a picture can show. */
const isPointing = (step: AgentStep) =>
	Boolean(placeOf(step)) && ["click", "drag", "move", "select"].includes(step.action);

/** What the guide says and shows. */
export function planGuide(input: Input): GuidePlan {
	const { title, steps, t } = input;
	const clips = sortClipRegions([...input.clips]);
	const videoEndMs = clips.reduce((end, clip) => Math.max(end, clip.endMs), 0);
	const shown: Shown[] = steps
		.filter(isAct)
		.flatMap((step) => {
			const event = eventOf(step);
			const span = event && whenShown(event, clips);
			return span ? [{ ...span, step }] : [];
		})
		.sort((a, b) => a.startMs - b.startMs);
	const firstDone = shown.findIndex(({ step }) => step.action !== "focus_window");
	const done = shown.filter(({ step }, index) => {
		// Before the demo begins, its window comes to the front.
		if (step.action === "focus_window") return index > firstDone && firstDone >= 0;
		if (step.action !== "move" || step.note) return true;
		// The pointer goes to a button before every click.
		return Boolean(step.label) && !isAtSamePlace(step, shown[index + 1]?.step);
	});

	/** Where the words go that are typed: to what was clicked last. */
	let field: AgentStepBox | undefined;
	const written = done.map(({ step, startMs, endMs }, index): GuideStep & { startMs: number } => {
		const next = done[index + 1];
		const clip = clips.find((each) => startMs >= each.startMs && startMs < each.endMs);
		const beforeMs = Math.round(Math.max(clip?.startMs ?? 0, startMs - BEFORE_MS));
		const moments = [beforeMs, startMs, endMs];
		const place = placeOf(step);
		if (step.action === "click" || step.action === "drag") field = place;

		// The mark tells apart what has the same name, so words next to it aren't needed.
		const said = { ...step, near: undefined };
		if (isHidden(place, moments, input)) said.label = undefined;
		const typesInto = place ?? field;
		if (step.action === "type" && isHidden(typesInto, moments, input)) said.text = undefined;

		let picture: GuidePicture | undefined;
		if (isPointing(step))
			picture = {
				atMs: beforeMs,
				...(place ? { mark: place } : {}),
				...(step.action === "drag" && step.to ? { to: step.to } : {}),
			};
		else if (step.action === "type" && !(next && isPointing(next.step)))
			// Otherwise the picture of the next step shows it.
			picture = {
				atMs: Math.round(
					Math.min(
						endMs + TYPED_MS,
						(next?.startMs ?? videoEndMs) - BEFORE_MS,
						(clip?.endMs ?? videoEndMs) - BEFORE_MS,
					),
				),
			};
		return {
			id: step.id,
			startMs,
			text: sayStep(said, t),
			...(step.note ? { note: step.note } : {}),
			...(picture ? { picture } : {}),
		};
	});

	const chapters = chaptersOf(steps, clips);
	const inSection = (startMs: number, endMs: number) =>
		written
			.filter((step) => step.startMs >= startMs && step.startMs < endMs)
			.map(({ startMs: _, ...step }) => step);
	const sections: GuideSection[] = chapters.length
		? chapters.map(({ id, title, startMs, endMs }) => ({
				id,
				title,
				steps: inSection(startMs, endMs),
			}))
		: [{ id: "all", steps: inSection(0, Number.POSITIVE_INFINITY) }];
	const lastMs = Math.max(0, Math.round(videoEndMs - LAST_MS));
	const last = written[written.length - 1]?.picture;
	const isShown = last && !last.mark && lastMs - last.atMs < SAME_MS;
	return {
		title,
		sections: sections.filter((section) => section.steps.length > 0),
		...(isShown ? {} : { result: { atMs: lastMs } }),
	};
}
