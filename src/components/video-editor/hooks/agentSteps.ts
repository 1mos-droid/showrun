import { flushSync } from "react-dom";
import type { AgentStep, AgentStepsFile } from "@/shared/agentSteps";
import type { EditedSteps } from "@/shared/editedSteps";
import { describeStep } from "@/shared/stepWords";
import { firstShown } from "../reshoot/mapClips";
import { eventOf, isAct } from "../reshoot/matchSteps";
import { placeOf, toPicture } from "../reshoot/places";
import type { useTimelineState } from "../state/useTimelineState";
import { chaptersOf } from "../steps/chapters";
import { captionsFromNotes, noteSettings } from "../steps/noteCaptions";
import { setChapters } from "../steps/plan";
import type { TakeSteps } from "../steps/useTakeSteps";
import type { useWaitingTime } from "../steps/useWaitingTime";
import { type ClipRegion, type CropRegion, sortClipRegions } from "../types";

// What an agent can do with the steps of the open recording. It gets their
// times in the edited video, because that is where it puts zooms and texts.

export type AgentStepsEdit = { action: "steps" } & (
	| { op: "read" }
	| {
			op: "edit";
			notes?: { id: string; text: string }[];
			/** All chapters. Each begins with a step. */
			chapters?: { title: string; startsWith: string }[];
	  }
	| { op: "cut_waiting" }
	| { op: "captions"; replaceExisting: boolean }
);

type Input = {
	take: TakeSteps;
	t: ReturnType<typeof useTimelineState>;
	crop: CropRegion;
	cutWaits: ReturnType<typeof useWaitingTime>["cutWaits"];
	/** Whether the project is still what the agent saw. */
	stillCurrent: () => boolean;
};

/** An agent waits this long for the names of buttons. Then it gets the rest. */
const READING_MS = 20_000;

const isChapter = ({ action }: AgentStep) => action === "chapter";
const round = (value: number) => Math.round(value * 10) / 10;

/** The moment a step happens, a click when the button goes down. */
const momentOf = (step: AgentStep) =>
	eventOf(step) ?? { startMs: step.startMs, endMs: step.startMs };

/** When the edited video shows each step. */
export function editedSteps(
	file: AgentStepsFile | null,
	clipRegions: readonly ClipRegion[],
	isPreparing: boolean,
): EditedSteps {
	const steps = file?.steps ?? [];
	const clips = sortClipRegions([...clipRegions]);
	const shown = steps.map((step) => {
		const span = isChapter(step) ? null : firstShown(momentOf(step), clips);
		return [step.id, span] as const;
	});
	const chapters = chaptersOf(steps, clips).map(({ id, startMs, endMs }) => {
		return [id, { startMs, endMs }] as const;
	});
	return { shown: Object.fromEntries([...shown, ...chapters]), isPreparing };
}

/** Says that there are steps to read. */
export function countSteps(file: AgentStepsFile | null, clips: readonly ClipRegion[]) {
	const steps = file?.steps ?? [];
	return { steps: steps.filter(isAct).length, chapters: chaptersOf(steps, clips).length };
}

/** Where a step is in the picture, in percent as texts and arrows are placed. */
function placeIn(step: AgentStep, crop: CropRegion) {
	const box = placeOf(step);
	if (!box) return {};
	const { position, size } = toPicture(box, crop);
	const isPoint = !box.width && !box.height;
	return {
		place: {
			x: round(position.x),
			y: round(position.y),
			...(isPoint ? {} : { width: round(size.width), height: round(size.height) }),
		},
	};
}

function describe(file: AgentStepsFile, { t, crop }: Pick<Input, "t" | "crop">) {
	const { steps, clicksOnly } = file;
	const { shown } = editedSteps(file, t.clipRegions, false);
	return {
		steps: steps
			.filter((step) => !isChapter(step))
			.map((step) => {
				const span = shown[step.id];
				const untilMs = span && span.endMs > span.startMs ? Math.round(span.endMs) : null;
				return {
					id: step.id,
					does: describeStep({ ...step, durationMs: step.endMs - step.startMs }),
					...(step.note ? { note: step.note } : {}),
					atMs: span && Math.round(span.startMs),
					...(untilMs ? { untilMs } : {}),
					...placeIn(step, crop),
				};
			}),
		chapters: chaptersOf(steps, t.clipRegions).map(({ id, title, startMs, endMs }) => {
			const mark = steps.findIndex((step) => step.id === id);
			const first = steps.slice(mark).find((step) => !isChapter(step));
			return { title, ...(first ? { startsWith: first.id } : {}), startMs, endMs };
		}),
		...(clicksOnly ? { clicksOnly } : {}),
	};
}

async function read({ take, t, crop }: Input) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<null>((resolve) => {
		timer = setTimeout(() => resolve(null), READING_MS);
	});
	const file = await Promise.race([take.read(), late]);
	clearTimeout(timer);
	const known = file ?? take.file;
	if (!known) return { error: "This recording has no steps." };
	return { ...describe(known, { t, crop }), ...(file ? {} : { stillReadingNames: true }) };
}

async function change(
	{ take }: Input,
	file: AgentStepsFile,
	{ notes = [], chapters }: Extract<AgentStepsEdit, { op: "edit" }>,
) {
	if (!notes.length && !chapters) return { error: "Give notes or chapters." };
	const known = new Set(file.steps.filter((step) => !isChapter(step)).map(({ id }) => id));
	const starts = chapters?.map(({ startsWith }) => startsWith) ?? [];
	if (![...notes.map(({ id }) => id), ...starts].every((id) => known.has(id)))
		return { error: "Unknown step ID. Read the steps again." };
	if (new Set(starts).size < starts.length)
		return { error: "Two chapters can't begin with the same step." };
	const isSaved = await take.change({
		...(chapters ? setChapters(file, chapters) : {}),
		...(notes.length
			? { notes: Object.fromEntries(notes.map(({ id, text }) => [id, text])) }
			: {}),
	});
	if (!isSaved) return { error: "The steps couldn't be saved. Check Showrun." };
	return { notes: notes.length, ...(chapters ? { chapters: chapters.length } : {}) };
}

export async function agentSteps(input: Input, edit: AgentStepsEdit) {
	const { take, t, cutWaits, stillCurrent } = input;
	const { file } = take;
	if (!take.isLoaded) return { error: "Showrun is still loading the steps. Try again." };
	if (!file)
		return {
			error: "This recording has no steps. Showrun knows them for what agents record, and for clicks where the system lets it see them.",
		};
	switch (edit.op) {
		case "read":
			return read(input);
		case "edit":
			return change(input, file, edit);
		case "cut_waiting": {
			const still = await take.findStill();
			if (!stillCurrent())
				return { error: "Project changed or request cancelled. Inspect again." };
			const cut = flushSync(() => cutWaits(still));
			return { cutMs: Math.round(cut?.cutMs ?? 0) };
		}
		case "captions": {
			const cues = captionsFromNotes(file.steps, t.clipRegions);
			if (!cues.length)
				return {
					error: "No step that this video shows has a note. Write some with edit_steps first.",
				};
			if (t.autoCaptions.length && !edit.replaceExisting)
				return { error: "Confirm replacement of existing captions first." };
			flushSync(() => {
				t.setAutoCaptions(cues);
				t.setAutoCaptionSettings(noteSettings(t.autoCaptionSettings));
			});
			return { captions: cues.length };
		}
	}
}
