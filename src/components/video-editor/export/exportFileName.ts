/** A readable name for a file or a folder that is valid on every system. */
export function safeFileName(name: string | undefined) {
	const title =
		(name ?? "")
			.replace(/[<>:"/\\|?*\p{Cc}]/gu, "-")
			.trim()
			.replace(/[. ]+$/, "") || "Untitled Project";
	return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(title) ? `_${title}` : title;
}

export function getExportFileName(projectName: string | undefined, format: "mp4" | "gif") {
	return `${safeFileName(projectName)}.${format}`;
}
