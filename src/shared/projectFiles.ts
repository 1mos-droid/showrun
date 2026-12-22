// Showrun saves projects as .showrun. Projects made by Recordly (.recordly)
// open and save in place; OpenScreen projects (.openscreen) open and are
// saved as a new .showrun file.

export const PROJECT_FILE_EXTENSION = "showrun";
/** Older formats Showrun still opens. */
export const LEGACY_PROJECT_FILE_EXTENSIONS = ["recordly", "openscreen"];
/** Formats Showrun saves back to the same file. */
export const IN_PLACE_PROJECT_FILE_EXTENSIONS = [PROJECT_FILE_EXTENSION, "recordly"];

const projectFilePattern = new RegExp(
	`\\.(?:${[PROJECT_FILE_EXTENSION, ...LEGACY_PROJECT_FILE_EXTENSIONS].join("|")})$`,
	"i",
);

/** True for a file name or path that ends in a project extension Showrun opens. */
export function isProjectFileName(name: string) {
	return projectFilePattern.test(name);
}

/** The name without its project extension. */
export function stripProjectFileExtension(name: string) {
	return name.replace(projectFilePattern, "");
}
