import type { ReshootNote } from "./reshootReport";
import { describeStep, inEnglish, type Words } from "./stepWords";

// What the report about a new take says. The other languages are in the locale
// files, under "reshoot".

export const REPORT_SENTENCES = {
	stepsAll_one: "The step is there again.",
	stepsAll_other: "All {{count}} steps are there again.",
	stepsSome: "{{done}} of {{total}} steps are there again.",
	stepGone: "This step is gone: {{step}}.",
	stepNew: "New step: {{step}}. It has no zoom and no note yet.",
	stepMoved: "This step is done at another moment now: {{step}}. Its zooms and notes went along.",
	renamed: "“{{was}}” is called “{{is}}” now.",
	waiting: "{{seconds}} seconds of extra waiting are left out.",
	nothingLeft: "None of the steps in the old video are left, so this is the whole new recording.",
	crop: "This step is outside the cropped picture now: {{step}}. Check the crop.",
	zoomsMoved_one: "A zoom moved with its button.",
	zoomsMoved_other: "{{count}} zooms moved with their buttons.",
	zoomGone: "A zoom is gone, because what it showed is.",
	zoomApart: "This zoom no longer shows this step: {{step}}. The places it covered moved apart.",
	zoomLostStep: "This zoom showed a step that is gone: {{step}}. Check where it looks now.",
	noteMoved: "The note “{{note}}” moved with its button.",
	noteTight:
		"The note “{{note}}” moved with its button, but there is little room left. Check that it still points at it.",
	noteGone: "The note “{{note}}” is gone, because what it was shown with is.",
	noteLostStep:
		"The note “{{note}}” was next to a step that is gone: {{step}}. Check whether it still fits.",
	noteOldName: "The note “{{note}}” still says “{{was}}”. The button is called “{{is}}” now.",
	// An arrow or a picture has no words to call it by.
	shapeMoved: "An arrow or picture moved with its button.",
	shapeTight:
		"An arrow or picture moved with its button, but there is little room left. Check that it still points at it.",
	shapeGone: "An arrow or picture is gone, because what it was shown with is.",
	shapeLostStep:
		"An arrow or picture was next to a step that is gone: {{step}}. Check whether it still fits.",
	blurBoth: "Check that this blur covers what it should. It covers the old and the new place.",
	blurSame: "Check that this blur covers what it should. It is still at its old place.",
	blurTracked:
		"Check that this blur covers what it should. It followed something in the old video. Now it covers the whole way.",
	captionsGone_one: "The caption “{{list}}” is gone, because what it was about is.",
	captionsGone_other: "{{count}} captions are gone, because what they were about is: {{list}}",
	captionOldName:
		"The caption “{{caption}}” still says “{{was}}”. The button is called “{{is}}” now.",
	voiceMoved: "Your voice from the last take is in the new video.",
	voiceSpeed: "Your voice is missing where the old video ran at another speed.",
	voiceLate:
		"The app is faster now, and the voice-over can't keep up. It is up to {{seconds}} s late.",
	soundLost:
		"The old recording had sound of its own, which this one doesn't have. If you spoke, record your voice again.",
	soundGone: "A sound is gone, because its place is.",
	musicShort: "The music ends {{seconds}} s before the video does. It isn't any longer.",
	webcamOff: "The camera picture can't be recorded again, so it is off.",
} as const;

type WithNumber<Key> = Key extends `${infer Base}_one` | `${infer Base}_other` ? Base : Key;
export type ReportSentence = WithNumber<keyof typeof REPORT_SENTENCES>;

/** Says one line of the report, in the person's language where it has that. */
export function sayReshootNote(
	{ key, vars = {}, steps = {}, text }: Omit<ReshootNote, "about">,
	t: Words = inEnglish,
): string {
	const sentences: Record<string, string | undefined> = REPORT_SENTENCES;
	const english = key
		? (sentences[key] ?? sentences[`${key}_${vars.count === 1 ? "one" : "other"}`])
		: undefined;
	if (!english) return text;
	const named = Object.entries(steps).map(([name, step]) => [name, describeStep(step, t)]);
	return t(`reshoot.${key}`, english, { ...vars, ...Object.fromEntries(named) });
}
