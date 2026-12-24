import { useEffect, useState } from "react";
import type { AgentStepsFile } from "@/shared/agentSteps";

/** What is known about how a recording was made. Null for one that nothing is known about. */
export function useTakeSteps(videoPath: string | null): AgentStepsFile | null {
	const [take, setTake] = useState<{ videoPath: string; file: AgentStepsFile } | null>(null);
	useEffect(() => {
		const api = window.electronAPI?.takeSteps;
		if (!api || !videoPath) return;
		let isCurrent = true;
		void api.load(videoPath).then(
			(file) => {
				if (isCurrent) setTake(file && { videoPath, file });
			},
			(error) => console.warn("Could not load the steps of this recording:", error),
		);
		return () => {
			isCurrent = false;
		};
	}, [videoPath]);
	return take?.videoPath === videoPath ? take.file : null;
}
