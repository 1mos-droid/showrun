import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../constants", () => ({ RECORDING_SESSION_MANIFEST_SUFFIX: ".recordly-session.json" }));
vi.mock("../utils", () => ({
	normalizeVideoSourcePath: (value: string | null | undefined) => value || null,
	parseJsonWithByteOrderMark: (value: string) => JSON.parse(value.replace(/^\uFEFF/, "")),
}));

import {
	getRecordingSessionManifestPath,
	persistRecordingSessionManifest,
	resolveRecordingSession,
} from "./session";

let directory: string;
let videoPath: string;
beforeEach(async () => {
	directory = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-session-"));
	videoPath = path.join(directory, "recording-1.mp4");
	await fs.writeFile(videoPath, "");
});
afterEach(() => fs.rm(directory, { recursive: true, force: true }));

it("restores the capture kind of a reopened recording without a webcam", async () => {
	await persistRecordingSessionManifest({ videoPath, captureSourceKind: "window" });

	await expect(resolveRecordingSession(videoPath)).resolves.toMatchObject({
		videoPath,
		webcamPath: null,
		captureSourceKind: "window",
	});
});

it("remembers that the system's own pointer is in the picture", async () => {
	await persistRecordingSessionManifest({ videoPath, hideOverlayCursorByDefault: true });
	expect(await resolveRecordingSession(videoPath)).toMatchObject({
		videoPath,
		hideOverlayCursorByDefault: true,
	});
	await persistRecordingSessionManifest({
		videoPath,
		captureSourceKind: "screen",
		hideOverlayCursorByDefault: false,
	});
	expect(await resolveRecordingSession(videoPath)).not.toHaveProperty(
		"hideOverlayCursorByDefault",
	);
});

it("keeps older manifests without a capture kind readable", async () => {
	const webcamPath = path.join(directory, "recording-1-webcam.mp4");
	await fs.writeFile(webcamPath, "");
	await fs.writeFile(
		getRecordingSessionManifestPath(videoPath),
		JSON.stringify({
			version: 2,
			videoFileName: "recording-1.mp4",
			webcamFileName: "recording-1-webcam.mp4",
		}),
	);

	const session = await resolveRecordingSession(videoPath);
	expect(session).toMatchObject({ videoPath, webcamPath });
	expect(session).not.toHaveProperty("captureSourceKind");
});

it("removes the manifest when there is neither a webcam nor a capture kind", async () => {
	await persistRecordingSessionManifest({ videoPath, captureSourceKind: "screen" });
	await persistRecordingSessionManifest({ videoPath });

	await expect(fs.access(getRecordingSessionManifestPath(videoPath))).rejects.toThrow();
});

it("remembers the built-in phone a take was recorded on, and only Showrun's own", async () => {
	await persistRecordingSessionManifest({ videoPath, phoneDevice: "rounded-notch" });
	expect(await resolveRecordingSession(videoPath)).toMatchObject({
		videoPath,
		phoneDevice: "rounded-notch",
	});
	await fs.writeFile(
		getRecordingSessionManifestPath(videoPath),
		JSON.stringify({ version: 2, videoFileName: "recording-1.mp4", phoneDevice: "a-phone" }),
	);
	expect(await resolveRecordingSession(videoPath)).not.toHaveProperty("phoneDevice");
});

it("remembers what was blurred while a take was live, and only what is a part of it", async () => {
	const area = { x: 0.1, y: 0.2, width: 0.3, height: 0.4 };
	await persistRecordingSessionManifest({ videoPath, blurredAreas: [area] });
	expect(await resolveRecordingSession(videoPath)).toMatchObject({ blurredAreas: [area] });
	await fs.writeFile(
		getRecordingSessionManifestPath(videoPath),
		JSON.stringify({
			version: 2,
			videoFileName: "recording-1.mp4",
			captureSourceKind: "window",
			blurredAreas: [null, { ...area, x: 7 }, { ...area, width: "all" }],
		}),
	);
	expect(await resolveRecordingSession(videoPath)).not.toHaveProperty("blurredAreas");
});
