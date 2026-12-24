import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
	LEGACY_PROJECT_FILE_EXTENSIONS,
	PROJECT_FILE_EXTENSION,
} from "../../../src/shared/projectFiles";
import { linkOrCopyExclusive } from "../linkOrCopyExclusive";

/** Publish a new project without overwriting a concurrent or existing save. */
export function createUntitledProject(directory: string, contents: string) {
	return createProject(
		directory,
		contents,
		(suffix) => `Untitled Project${suffix ? ` ${suffix}` : ""}`,
	);
}

/** The same with the first of these names that is free. */
export async function createProject(
	directory: string,
	contents: string,
	nameFor: (attempt: number) => string,
) {
	await fs.mkdir(directory, { recursive: true });
	const temporary = path.join(directory, `.recordly-new-${randomUUID()}.tmp`);
	try {
		const file = await fs.open(temporary, "wx");
		try {
			await file.writeFile(contents, "utf8");
			await file.sync();
		} finally {
			await file.close();
		}
		for (let suffix = 0; ; suffix++) {
			const name = nameFor(suffix);
			const target = path.join(directory, `${name}.${PROJECT_FILE_EXTENSION}`);
			// A Recordly project of the same name would show twice in the library.
			if (await legacyProjectExists(directory, name)) continue;
			try {
				await linkOrCopyExclusive(temporary, target);
				return target;
			} catch (error) {
				const { code } = error as NodeJS.ErrnoException;
				if (code === "EEXIST") continue;
				if (code === "EISDIR" && (await fs.lstat(target)).isDirectory()) continue;
				throw error;
			}
		}
	} finally {
		await fs.rm(temporary, { force: true });
	}
}

async function legacyProjectExists(directory: string, name: string) {
	for (const extension of LEGACY_PROJECT_FILE_EXTENSIONS) {
		try {
			await fs.lstat(path.join(directory, `${name}.${extension}`));
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	return false;
}
