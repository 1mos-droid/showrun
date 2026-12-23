import { closeClipGaps, rippleRegionAnchors, rippleRegions } from "../clipSequence";
import type { ProjectEditorState } from "../projectPersistenceTypes";
import { type ClipRegion, clipsToTrims, DEFAULT_CROP_REGION, trimsToClips } from "../types";
import { captionAt, findOldNames, followCaptions } from "./captions";
import { type Context, shownNow, shownSteps } from "./context";
import { mapClips, type NewCut } from "./mapClips";
import { follow, type MapPart, mapTake, type Take } from "./mapTake";
import { eventOf, isAct, matchSteps, type StepMatch, sameText } from "./matchSteps";
import { followAnnotations } from "./notes";
import { centerOf, placeOf } from "./places";
import { count, nameOf, quote, type ReshootNote, type ReshootReport, sentence } from "./report";
import { followSounds, type Sounds } from "./sounds";
import { lengthOf, sum } from "./spans";
import { followZooms } from "./zooms";

export type { Sounds, Take };
export type { ReshootNote, ReshootReport };

type Editor = Partial<ProjectEditorState>;

const endOf = (clips: readonly ClipRegion[]) => clips[clips.length - 1]?.endMs ?? 0;

/** The project as the editor shows it, also when an older version saved it. */
function openedProject(editor: Editor, durationMs: number): Editor & { clipRegions: ClipRegion[] } {
	const saved = (editor.clipRegions ?? []).map((clip) => ({
		...clip,
		speed: Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1,
	}));
	const clips = saved.length
		? saved
		: trimsToClips(editor.trimRegions ?? [], Math.round(durationMs));
	const clipRegions = closeClipGaps(clips);
	if (clipRegions.every((clip) => clips.includes(clip))) return { ...editor, clipRegions };
	return {
		...editor,
		clipRegions,
		zoomRegions: rippleRegions(editor.zoomRegions ?? [], clips, clipRegions),
		annotationRegions: rippleRegions(editor.annotationRegions ?? [], clips, clipRegions),
		audioRegions: rippleRegionAnchors(editor.audioRegions ?? [], clips, clipRegions),
	};
}

/** What is different about the steps themselves. */
function reportSteps(match: StepMatch, cut: NewCut, context: Context) {
	const { notes, crop } = context;
	const acts = <T extends { before: Take["steps"][number] }>(list: T[]) =>
		list.filter(({ before }) => isAct(before));
	const pairs = acts(match.pairs);
	const moved = acts(match.moved);
	const [left, come] = [
		new Set(moved.map(({ before }) => before)),
		new Set(moved.map(({ after }) => after)),
	];
	const removed = match.removed.filter((step) => isAct(step) && !left.has(step));
	const added = match.added.filter((step) => isAct(step) && !come.has(step));
	const at = (step: Take["steps"][number]) => {
		const event = eventOf(step);
		const ms = event && shownNow(cut, event.startMs);
		return ms === null ? {} : { atMs: Math.round(ms) };
	};
	const total = pairs.length + moved.length + removed.length;
	if (total)
		notes.push({
			about: "steps",
			text:
				removed.length === 0
					? `All ${count(total, "step")} are there again.`
					: `${total - removed.length} of ${count(total, "step")} are there again.`,
		});
	for (const step of removed)
		notes.push({ about: "steps", text: `${sentence(nameOf(step))} is not in it any more.` });
	for (const step of added)
		notes.push({
			about: "steps",
			text: `${sentence(nameOf(step))} is new. It has no zoom and no note yet.`,
			...at(step),
		});
	for (const { after } of moved)
		notes.push({
			about: "steps",
			text: `${sentence(nameOf(after))} is done at another moment now. Its zooms and notes went along.`,
			...at(after),
		});
	for (const { before, after } of [...pairs, ...moved]) {
		if (before.label && after.label && !sameText(before.label, after.label))
			notes.push({
				about: "steps",
				text: `${quote(before.label)} is called ${quote(after.label)} now.`,
				...at(after),
			});
		const [was, is] = [placeOf(before), placeOf(after)];
		if (!was || !is) continue;
		const visible = (place: typeof was) => {
			const { x, y } = centerOf(place);
			return (
				x >= crop.x && x <= crop.x + crop.width && y >= crop.y && y <= crop.y + crop.height
			);
		};
		if (visible(was) && !visible(is))
			notes.push({
				about: "crop",
				text: `${sentence(nameOf(after))} is outside the cropped picture now. Check the crop.`,
				check: true,
				...at(after),
			});
	}
}

/** The waiting that was left out because the app was slower this time. */
function reportWaiting(parts: readonly MapPart[], notes: ReshootNote[]) {
	const waits = parts.filter(({ cut, from }) => cut && lengthOf(from) === 0);
	const total = sum(waits.map(({ to }) => lengthOf(to)));
	if (total >= 500)
		notes.push({
			about: "cut",
			text: `${(total / 1000).toFixed(1)} seconds of extra waiting are left out.`,
		});
}

/**
 * Makes the edit of one take again for another: the same cuts, zooms, notes
 * and sounds, at the same steps. The old project isn't changed.
 */
export function reshootProject(
	project: Editor,
	from: Take,
	to: Take,
	sounds: Sounds = {},
): { editor: Editor; report: ReshootReport } {
	const editor = openedProject(project, from.durationMs);
	const oldClips = editor.clipRegions;
	const match = matchSteps(from.steps, to.steps);
	const parts = mapTake(from, to, match, oldClips);
	let cut = mapClips(oldClips, parts);
	const notes: ReshootNote[] = [];
	if (!cut.clips.length) {
		// Nothing that was shown is left. The whole new take is more use than none.
		const endMs = Math.max(1, Math.round(to.durationMs));
		const whole: ClipRegion = { id: "clip-1", startMs: 0, endMs, speed: 1 };
		cut = { clips: [whole], timeline: cut.timeline, origins: new Map() };
		notes.push({
			about: "cut",
			text: "None of the steps in the old video are left, so this is the whole new recording.",
			check: true,
		});
	}
	const context: Context = {
		steps: shownSteps(from.steps, match, oldClips),
		parts,
		oldClips,
		cut,
		oldEndMs: endOf(oldClips),
		newEndMs: endOf(cut.clips),
		crop: editor.cropRegion ?? DEFAULT_CROP_REGION,
		notes,
	};

	reportSteps(match, cut, context);
	reportWaiting(parts, notes);
	const zoomRegions = followZooms(editor.zoomRegions ?? [], context);
	const annotationRegions = followAnnotations(editor.annotationRegions ?? [], context);
	const { regions: audioRegions, voice } = followSounds(
		editor.audioRegions ?? [],
		context,
		sounds,
	);
	const autoCaptions = followCaptions(
		editor.autoCaptions ?? [],
		context,
		(ms) => voice.find((part) => ms >= part.startMs && ms < part.endMs)?.shiftMs ?? null,
	);
	findOldNames(
		[
			...autoCaptions.map((cue) => ({
				kind: "caption" as const,
				text: cue.text,
				atMs: captionAt(cue, context),
			})),
			...annotationRegions
				.filter(({ type }) => type === "text")
				.map(({ content, startMs }) => ({
					kind: "note" as const,
					text: content,
					atMs: startMs,
				})),
		],
		context,
	);

	const settings = editor.sourceAudioTrackSettingsByClip;
	const { webcam } = editor;
	if (webcam?.enabled && webcam.sourcePath)
		notes.push({
			about: "webcam",
			text: "The camera picture can't be recorded again, so it is off.",
			check: true,
		});
	const clips = cut.clips;
	return {
		editor: {
			...editor,
			clipRegions: clips,
			trimRegions: clipsToTrims(clips, Math.round(to.durationMs)),
			// Old projects keep speeds apart from the clips, on the recording's clock.
			speedRegions: (editor.speedRegions ?? []).flatMap((region) => {
				const startMs = Math.round(follow(parts, region.startMs, "start"));
				const endMs = Math.round(follow(parts, region.endMs, "end"));
				return endMs > startMs ? [{ ...region, startMs, endMs }] : [];
			}),
			// The editor stretches this clip while a recording is still being saved.
			autoFullTrackClipId: null,
			autoFullTrackClipEndMs: null,
			zoomRegions,
			annotationRegions,
			audioRegions,
			autoCaptions,
			...(settings
				? {
						sourceAudioTrackSettingsByClip: Object.fromEntries(
							clips.flatMap(({ id }) => {
								const own = settings[cut.origins.get(id) ?? id];
								return own ? [[id, { ...own }]] : [];
							}),
						),
					}
				: {}),
			...(webcam
				? {
						webcam: {
							...webcam,
							enabled: false,
							sourcePath: null,
							visibleRanges: undefined,
						},
					}
				: {}),
		},
		report: {
			notes: [...notes.filter(({ check }) => check), ...notes.filter(({ check }) => !check)],
			lengthMs: { before: context.oldEndMs, after: context.newEndMs },
		},
	};
}
