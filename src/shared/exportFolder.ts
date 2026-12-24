// Exports that are several files, next to each other in a folder of their own:
// a written guide, or one GIF for every chapter.

export type GuidePicture = {
	/** Its file name. */
	name: string;
	width: number;
	height: number;
	/** The JPEG in base64. */
	data: string;
};

export type GuideFiles = { markdown: string; html: string; pictures: GuidePicture[] };

export type ExportFolderApi = {
	/** Asks where to save. Gives the path of a folder that isn't there yet, or null. */
	choose(name: string, title: string): Promise<string | null>;
	/** Writes a guide into a folder, in place of the guide that is there. Gives its page. */
	saveGuide(folder: string, files: GuideFiles): Promise<string>;
	/** Opens a guide that was just saved in the browser. */
	openGuide(page: string): Promise<void>;
};

/** What the editor asks the main process. */
export type ExportFolderCommand =
	| { do: "choose"; name: string; title: string }
	| { do: "saveGuide"; folder: string; files: GuideFiles }
	| { do: "openGuide"; page: string };

export const GUIDE_PAGE = "guide.html";
export const GUIDE_TEXT = "guide.md";
/** Where the pictures of the Markdown file are. */
export const GUIDE_PICTURES = "images";
/** How the page says who made it. */
export const GUIDE_MAKER = '<meta name="generator" content="Showrun">';
export const isGuidePicture = (name: string) => /^(step-\d{2,}|result)\.jpg$/.test(name);
