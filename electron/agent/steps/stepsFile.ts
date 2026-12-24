import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import {
	type AgentStepsFile,
	agentStepsPath,
	readAgentSteps,
} from "../../../src/shared/agentSteps";

// The file beside a take's video that holds its steps.

/** The saved steps, or null when there is no file yet. */
export async function readStepsFile(videoPath: string): Promise<AgentStepsFile | null> {
	let saved: string;
	try {
		saved = await fs.readFile(agentStepsPath(videoPath), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
	let content: unknown;
	try {
		content = JSON.parse(saved);
	} catch {
		throw new Error("The steps of this recording are damaged.");
	}
	const file = readAgentSteps(content);
	if (!file) throw new Error("The steps of this recording come from a newer version of Showrun.");
	return file;
}

/** Saves the steps whole or not at all. */
export async function writeStepsFile(videoPath: string, file: AgentStepsFile) {
	const target = agentStepsPath(videoPath);
	const part = `${target}.${randomUUID()}.tmp`;
	try {
		await fs.writeFile(part, `${JSON.stringify(file, null, "\t")}\n`, {
			encoding: "utf8",
			flag: "wx",
			// Only the person's own account can read what was typed.
			mode: 0o600,
		});
		await fs.rename(part, target);
	} catch (error) {
		await fs.rm(part, { force: true });
		throw error;
	}
}
