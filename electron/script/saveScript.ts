import fs from "node:fs/promises";
import path from "node:path";
import type { PlannedStep } from "../../src/shared/agentSteps";
import type { SavedDemoScript } from "../../src/shared/demoScript";
import { loadLastTake, privateTexts } from "../agent/steps/lastTake";
import { loadTakeSteps, readTakeStill, readTakeTargets } from "../agent/steps/takeSteps";
import { type DemoScript, readDemoScript, type ScriptStep } from "./demoScript";
import { type LookProject, writeLook } from "./lookFiles";
import { type Output, readOutput } from "./outputs";
import { privateVariable } from "./scriptPlan";
import { ScriptError } from "./scriptValues";
import { writeDemoScript } from "./writeScript";

// "Save as script": demo.yaml says what to do, demo.showrun has the edits, and
// demo-take/ holds a small copy of the recording that the edits were made for.

const isThere = (file: string) =>
	fs.lstat(file).then(
		() => true,
		() => false,
	);

/** "Your password" as a name that also works for a variable. */
const slug = (text: string) =>
	text
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40);

/** Names the private texts after the fields they go into. */
function namePrivateTexts(plan: readonly PlannedStep[]): ScriptStep[] {
	const fields = new Map(privateTexts(plan).map(({ id, field }) => [id, field]));
	const taken = new Set<string>();
	return plan.map((step) => {
		if (!fields.has(step.id)) return step;
		const base = slug(fields.get(step.id) ?? "") || "text";
		let name = base;
		for (let number = 2; taken.has(name); number++) name = `${base}-${number}`;
		taken.add(name);
		return { ...step, private: name };
	});
}

/** Whether there is something to write down. The player leaves these steps out, too. */
const saysSomething = ({ action, note, text, secret }: PlannedStep) =>
	action === "chapter" ? Boolean(note) : action !== "type" || Boolean(text || secret);

/** The script that gets replaced, as text. */
const readOld = (scriptPath: string) => fs.readFile(scriptPath, "utf8").catch(() => null);

/** What that script makes. Someone may have written that by hand. */
function outputsOf(old: string | null): Output[] | undefined {
	try {
		return old === null ? undefined : readDemoScript(old).outputs;
	} catch {
		return undefined;
	}
}

/** Never writes a script that can't be read again. */
function write(script: DemoScript, comments: string[]) {
	const text = writeDemoScript(script, comments);
	try {
		readDemoScript(text);
	} catch (error) {
		if (error instanceof ScriptError)
			throw new Error(`These steps can't be written down yet. ${error.message}`);
		throw error;
	}
	return text;
}

/** Saves a project as a script, with everything that is needed to shoot it somewhere else. */
export async function saveScript(
	projectPath: string,
	scriptPath: string,
	signal?: AbortSignal,
): Promise<SavedDemoScript> {
	const { dir, name, ext } = path.parse(scriptPath);
	if (!path.isAbsolute(scriptPath) || !/^\.ya?ml$/i.test(ext))
		throw new Error("The name of a script ends with .yaml, like demo.yaml.");
	const look = path.join(dir, `${name}.showrun`);
	const folder = path.join(dir, `${name}-take`);
	const isOwnLook = path.resolve(projectPath) === look;
	const old = await readOld(scriptPath);
	if (!isOwnLook && !old?.includes(path.basename(look)))
		for (const file of [look, folder])
			if (await isThere(file))
				throw new Error(
					`${path.basename(file)} is in that folder already, and it doesn't belong to a script. Choose another name.`,
				);

	const last = await loadLastTake(projectPath);
	const { videoPath } = last;
	await Promise.all([readTakeTargets(videoPath), readTakeStill(videoPath)]);
	signal?.throwIfAborted();
	const file = await loadTakeSteps(videoPath);
	if (!file) throw new Error("The steps of this recording are gone.");
	// With the labels, which are only known now.
	const { plan } = await loadLastTake(projectPath);
	const steps = namePrivateTexts(plan.filter(saysSomething));
	const variables = steps.flatMap((step) =>
		step.private ? [privateVariable(step.private)] : [],
	);
	const script = path.basename(scriptPath);
	const command = `showrun shoot ${/^[\w.-]+$/.test(script) ? script : `"${script}"`}`;
	const text = write(
		{
			record: file.target ?? { kind: "screen", name: "" },
			look: path.basename(look),
			steps,
			outputs: outputsOf(old) ?? [readOutput({ file: `${name}.mp4` })],
		},
		[
			`Shoot it with: ${command}`,
			`Its zooms, cuts and texts are in ${path.basename(look)}. Open that in Showrun to change them.`,
			...(variables.length ? [`Private text comes from ${variables.join(" and ")}.`] : []),
			...(file.target
				? []
				: ['Check "record": it can also be a window, like "window: My App".']),
		],
	);
	if (!isOwnLook)
		await writeLook(
			{ project: last.project as LookProject, videoPath, file },
			{ look, folder },
			signal,
		);
	await fs.writeFile(scriptPath, text);
	return { path: scriptPath, command, variables, isTargetUnknown: !file.target };
}
