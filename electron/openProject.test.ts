import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => "/tmp", getAppPath: () => "/tmp" } }));

import { setCurrentProjectPath } from "./ipc/state";
import { openProject } from "./openProject";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	setCurrentProjectPath(null);
});

it("waits while the editor saves a change", async () => {
	setCurrentProjectPath("/projects/Demo.showrun");
	let isSaved = false;
	const found = openProject(() => isSaved);
	await vi.advanceTimersByTimeAsync(1000);
	isSaved = true;
	await vi.advanceTimersByTimeAsync(1000);
	await expect(found).resolves.toEqual({ path: "/projects/Demo.showrun", isUnsaved: false });
});

it("doesn't wait for an export, and says that one is running", async () => {
	setCurrentProjectPath("/projects/Demo.showrun");
	await expect(
		openProject(
			() => true,
			() => true,
		),
	).rejects.toThrow("exporting");
});

it("says so when it can't be saved, and doesn't wait for one without a file", async () => {
	setCurrentProjectPath("/projects/Demo.showrun");
	const found = openProject(() => false);
	await vi.advanceTimersByTimeAsync(15_000);
	await expect(found).resolves.toMatchObject({ isUnsaved: true });
	setCurrentProjectPath(null);
	await expect(openProject(() => false)).resolves.toEqual({ path: null, isUnsaved: true });
});
