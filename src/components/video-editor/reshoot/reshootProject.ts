import { closeClipGaps, rippleRegionAnchors, rippleRegions } from "../clipSequence";
import type { ProjectEditorState } from "../projectPersistenceTypes";
import {
	type ClipRegion,
	clipsToTrims,
	DEFAULT_CROP_REGION,
	mapTimelineTimeToSourceTime,
	trimsToClips,
} from "../types";
import { captionAt, findOldNames, followCaptions } from "./captions";
import { type Context, shownNow, shownSteps } from "./context";
import { mapClips, type NewCut } from "./mapClips";
import { follow, type MapPart, mapTake, type Take } from "./mapTake";
import { eventOf, isAct, matchSteps, type StepMatch, sameText } from "./matchSteps";
import { followAnnotations } from "./notes";
import { centerOf, placeOf } from "./places";
import { type ReshootNote, type ReshootReport, reportLine, toSeconds } from "./report";
import { followSounds, type Sounds, voiceRegions } from "./sounds";
import { lengthOf, sum } from "./spans";
import { followZooms } from "./zooms";

export type { Sounds, Take };
export type { ReshootNote, ReshootReport };

type Editor = Partial<ProjectEditorState>;

const endOf = (clips: readonly ClipRegion[]) => clips[clips.length - 1]?.endMs ?? 0;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null;
const areNumbers = (value: unknown, ...keys: string[]) =>
	isRecord(value) && keys.every((key) => Number.isFinite(value[key]));

/** Leaves out what the editor can't show either, as in a file that someone changed by hand. */
function readable(editor: Editor): Editor {
	const isTimed = <T>(region: T) =>
		areNumbers(region, "startMs", "endMs") &&
		typeof (region as { id?: unknown }).id === "string";
	const lists = {
		clipRegions: editor.clipRegions?.filter(isTimed),
		trimRegions: editor.trimRegions?.filter(isTimed),
		speedRegions: editor.speedRegions?.filter(isTimed),
		zoomRegions: editor.zoomRegions?.filter(
			(zoom) => isTimed(zoom) && areNumbers(zoom.focus, "cx", "cy"),
		),
		annotationRegions: editor.annotationRegions?.filter(
			(note) =>
				isTimed(note) &&
				areNumbers(note.position, "x", "y") &&
				areNumbers(note.size, "width", "height"),
		),
		audioRegions: editor.audioRegions?.filter(isTimed),
		autoCaptions: editor.autoCaptions?.filter(
			(cue) => isTimed(cue) && typeof cue.text === "string",
		),
	};
	const { cropRegion, ...rest } = editor;
	return {
		...rest,
		...Object.fromEntries(Object.entries(lists).filter(([, list]) => list)),
		...(cropRegion && areNumbers(cropRegion, "x", "y", "width", "height")
			? { cropRegion }
			: {}),
	};
}

/** The project as the editor shows it, also when an older version saved it. */
function openedProject(
	project: Editor,
	durationMs: number,
): Editor & { clipRegions: ClipRegion[] } {
	const editor = readable(project);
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

/** The clips that the finished video of a project is made of. */
export const editedClips = (project: Editor, durationMs: number): ClipRegion[] =>
	openedProject(project, durationMs).clipRegions;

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
		notes.push(
			removed.length === 0
				? reportLine("steps", "stepsAll", { vars: { count: total } })
				: reportLine("steps", "stepsSome", {
						vars: { done: total - removed.length, total },
					}),
		);
	for (const step of removed) notes.push(reportLine("steps", "stepGone", { step }));
	for (const step of added) notes.push(reportLine("steps", "stepNew", { step, ...at(step) }));
	for (const { after } of moved)
		notes.push(reportLine("steps", "stepMoved", { step: after, ...at(after) }));
	for (const { before, after } of [...pairs, ...moved]) {
		if (before.label && after.label && !sameText(before.label, after.label))
			notes.push(
				reportLine("steps", "renamed", {
					vars: { was: before.label, is: after.label },
					...at(after),
				}),
			);
		const [was, is] = [placeOf(before), placeOf(after)];
		if (!was || !is) continue;
		const visible = (place: typeof was) => {
			const { x, y } = centerOf(place);
			return (
				x >= crop.x && x <= crop.x + crop.width && y >= crop.y && y <= crop.y + crop.height
			);
		};
		if (visible(was) && !visible(is))
			notes.push(reportLine("crop", "crop", { step: after, check: true, ...at(after) }));
	}
}

/** The waiting that was left out because the app was slower this time. */
function reportWaiting(parts: readonly MapPart[], notes: ReshootNote[]) {
	const waits = parts.filter(({ cut, from }) => cut && lengthOf(from) === 0);
	const total = sum(waits.map(({ to }) => lengthOf(to)));
	if (total >= 500)
		notes.push(reportLine("cut", "waiting", { vars: { seconds: toSeconds(total) } }));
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
		notes.push(reportLine("cut", "nothingLeft", { check: true }));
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
	const settings = editor.sourceAudioTrackSettingsByClip;
	const imported = editor.audioRegions ?? [];
	const spoken = sounds.voice
		? voiceRegions(sounds.voice, oldClips, imported, settings, notes)
		: [];
	const { regions: audioRegions, voice } = followSounds([...imported, ...spoken], context, {
		...sounds,
		speech: new Map([
			...(sounds.speech ?? []),
			...spoken.map(({ id }) => [id, sounds.voice?.speech ?? []] as const),
		]),
	});
	if (sounds.lost) notes.push(reportLine("sound", "soundLost", { check: true }));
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

	const { webcam } = editor;
	if (webcam?.enabled && webcam.sourcePath)
		notes.push(reportLine("webcam", "webcamOff", { check: true }));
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
			// Cuts can change afterwards. The recording's own clock never does.
			notes: [
				...notes.filter(({ check }) => check),
				...notes.filter(({ check }) => !check),
			].map(({ atMs, ...note }) => ({
				...note,
				...(atMs === undefined
					? {}
					: { atMs: Math.round(mapTimelineTimeToSourceTime(atMs, clips)) }),
			})),
			lengthMs: { before: context.oldEndMs, after: context.newEndMs },
		},
	};
}
