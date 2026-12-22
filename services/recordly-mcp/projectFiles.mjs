// Showrun saves projects as .showrun and still reads Recordly's .recordly
// projects. Keep in step with src/shared/projectFiles.ts.

export const PROJECT_EXTENSION = ".showrun";
export const PROJECT_EXTENSIONS = [PROJECT_EXTENSION, ".recordly"];

/** The extension a project file name ends with, or null. */
export function projectExtension(name) {
	const lower = String(name).toLowerCase();
	return PROJECT_EXTENSIONS.find((extension) => lower.endsWith(extension)) ?? null;
}
