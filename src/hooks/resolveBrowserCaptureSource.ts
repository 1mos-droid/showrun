/** The source as Chromium lists it now, because a screen's name can change. */
export async function resolveBrowserCaptureSource(source: ProcessedDesktopSource) {
	if (!source?.id?.startsWith("screen:")) {
		return source;
	}

	// Linux/Wayland portal sentinel: do NOT call getSources here, because
	// on Wayland that triggers an additional xdg-desktop-portal dialog.
	// The sentinel is handled later by routing through getDisplayMedia,
	// which lets the portal pick the source in a single dialog.
	if (source.id === "screen:linux-portal") {
		return source;
	}

	try {
		const liveSources = await window.electronAPI.getSources({
			types: ["screen"],
			thumbnailSize: { width: 1, height: 1 },
			fetchWindowIcons: false,
		});

		const exactMatch = liveSources.find((candidate) => candidate.id === source.id);
		if (exactMatch) {
			return {
				...source,
				id: exactMatch.id,
				name: exactMatch.name ?? source.name,
				display_id: exactMatch.display_id ?? source.display_id,
			};
		}

		const displayMatch = liveSources.find(
			(candidate) => String(candidate.display_id ?? "") === String(source.display_id ?? ""),
		);
		if (displayMatch) {
			return {
				...source,
				id: displayMatch.id,
				name: displayMatch.name ?? source.name,
				display_id: displayMatch.display_id ?? source.display_id,
			};
		}
	} catch (error) {
		console.warn("Failed to resolve browser capture source:", error);
	}

	return source;
}
