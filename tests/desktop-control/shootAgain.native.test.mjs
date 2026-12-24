import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { root, startTaskbook } from "./harness.mjs";
import { connectAgent, startShowrun, until, wait } from "./showrun.mjs";

// The whole way of "Shoot again", in the built app and on the real desktop: an
// agent records a demo of Taskbook, the video is edited, Taskbook changes, and
// the demo is shot again. Every edit has to be on the same step as before.
//
// npx vite build && npm run normalize:electron-main-cjs
// SHOWRUN_DESKTOP_CONTROL_TEST=1 node --test tests/desktop-control/shootAgain.native.test.mjs
// On Linux, give it a screen of its own: tests/desktop-control/on-hidden-screen.sh
// SHOWRUN_DESKTOP_CONTROL_OUT keeps both takes, the log and a picture.

/** The button is somewhere else, has another name, and everything takes longer. */
const NEW_VERSION = {
	theme: "dark",
	addLabel: "Create project",
	addPlace: "side",
	slowMs: 600,
	// GitHub's Windows screens have room for little more than its window.
	position: [12, 24],
};

const readLines = async (file) => (await readFile(file, "utf8")).trim().split("\n").map(JSON.parse);
const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));

/** A project together with the steps of its recording. */
async function readTake(projectPath) {
	const project = await readJson(projectPath);
	const { steps, reshot } = await readJson(`${project.videoPath}.steps.json`);
	return {
		project,
		editor: project.editor,
		acts: steps.filter(({ action }) => action !== "chapter"),
		report: (reshot?.notes ?? []).map(({ text }) => text),
	};
}

const eventOf = ({ pressMs, startMs }) => pressMs ?? startMs;
const speedOf = ({ speed }) => speed || 1;
const sourceStart = ({ sourceStartMs, startMs }) => sourceStartMs ?? startMs;
const sourceEnd = (clip) => sourceStart(clip) + (clip.endMs - clip.startMs) * speedOf(clip);
const lengthOf = ({ editor }) => Math.max(...editor.clipRegions.map(({ endMs }) => endMs));

/** The clip that shows a moment of the recording. */
const clipAt = ({ editor }, ms) =>
	editor.clipRegions.find((clip) => ms >= sourceStart(clip) && ms < sourceEnd(clip));

/** When the finished video shows a moment of the recording. */
function shownAt(take, ms) {
	const clip = clipAt(take, ms);
	return clip ? clip.startMs + (ms - sourceStart(clip)) / speedOf(clip) : null;
}

const timesOf = (take) =>
	take.acts
		.map((step) => {
			const shown = shownAt(take, eventOf(step));
			return `${step.label ?? step.text}: ${shown === null ? "cut out" : `${Math.round(shown)} ms`}`;
		})
		.join(", ");

/** Where Taskbook had something when the demo began, in parts of its window. */
async function placeOf(log, id) {
	const { bounds, elements } = (await readLines(log)).find(({ type }) => type === "layout");
	const { x, y, width, height } = elements[id];
	return {
		x: (x - bounds.x) / bounds.width,
		y: (y - bounds.y) / bounds.height,
		width: width / bounds.width,
		height: height / bounds.height,
	};
}

/** Records the demo and saves its project. */
async function record(call, showrun) {
	const window = /^(\S+): Taskbook/m.exec(await call("list_windows"))?.[1];
	assert.ok(window, "Taskbook can be recorded");
	await call("start_recording", { window });
	await call("start_step", { title: "Create a project" });
	await call("click_text", { text: "New project" });
	await wait(700);
	await call("type_text", { text: "Website" });
	await call("click_text", { text: "Create" });
	await wait(900);
	await call("click_text", { text: "Import", note: "A mistake that will be cut out" });
	await wait(500);
	await call("start_step", { title: "Find it again" });
	await call("click_text", { text: "Search" });
	await call("type_text", { text: "web" });
	await wait(1200);
	await call("stop_recording");
	const editor = await showrun.window("windowType=editor");
	await editor
		.locator('[data-timeline-item][data-variant="clip"]')
		.first()
		.waitFor({ timeout: 60_000 });
	await wait(1500);
	await editor.keyboard.press("ControlOrMeta+s");
	return until("The first project", async () => (await showrun.projects())[0]);
}

/** One edit of every kind, each on its step. */
async function edit(take, log) {
	const { editor, acts } = take;
	const [add, , create, mistake, search, query] = acts;
	assert.deepEqual(
		[add, create, mistake, search].map(({ label }) => label),
		["New project", "Create", "Import", "Search"],
	);
	const endMs = Math.max(...editor.clipRegions.map(sourceEnd));
	const cut = { startMs: mistake.startMs - 100, endMs: mistake.endMs + 200 };
	const fast = { startMs: query.startMs, endMs: query.endMs + 600 };
	let length = 0;
	editor.clipRegions = [
		{ startMs: 0, endMs: cut.startMs, speed: 1 },
		{ startMs: cut.endMs, endMs: fast.startMs, speed: 1 },
		{ ...fast, speed: 2 },
		{ startMs: fast.endMs, endMs, speed: 1 },
	].map(({ startMs: sourceStartMs, endMs, speed }, index) => {
		const startMs = length;
		length += Math.round((endMs - sourceStartMs) / speed);
		return { id: `clip-${index + 1}`, startMs, endMs: length, sourceStartMs, speed };
	});
	const around = (step, before, after) => {
		const at = Math.round(shownAt(take, eventOf(step)));
		return { startMs: Math.max(0, at - before), endMs: Math.min(length, at + after) };
	};
	editor.zoomRegions = [add, create, search].map((step, index) => ({
		id: `zoom-${index + 1}`,
		...around(step, 500, 600),
		depth: 2,
		focus: step.at,
		focusSpace: "source",
		mode: "manual",
	}));
	const row = await placeOf(log, "row-4");
	editor.annotationRegions = [
		{
			id: "annotation-1",
			type: "text",
			content: "Start here",
			...around(add, 700, 500),
			position: { x: (add.at.cx - 0.09) * 100, y: (add.at.cy + 0.05) * 100 },
			size: { width: 18, height: 6 },
			style: { fontSize: 22, color: "#ffffff", backgroundColor: "#1f6f54" },
			zIndex: 1,
		},
		{
			id: "annotation-2",
			type: "blur",
			content: "",
			startMs: 0,
			endMs: around(create, 0, 0).endMs,
			position: { x: row.x * 100, y: row.y * 100 },
			size: { width: 20, height: row.height * 100 },
			style: {},
			zIndex: 2,
			blurIntensity: 20,
		},
	];
	// Captions count on the recording's own clock.
	const caption = (id, text, step) => ({
		id,
		text,
		startMs: eventOf(step) - 300,
		endMs: eventOf(step) + 400,
	});
	editor.autoCaptions = [
		caption("1", "Click New project.", add),
		caption("2", "Then look for it.", search),
	];
	editor.audioRegions = [
		{ id: "audio-1", startMs: 0, endMs: length, audioPath: "music.mp3", volume: 0.5 },
	];
}

/** Shoots it again, and answers what Showrun asks about the renamed button. */
async function shootAgain(t, call, project) {
	const questions = [];
	let status = await call("shoot_again", { project });
	for (let i = 0; i < 8 && !/^(Done|Stopped|It didn't)/.test(status); i++) {
		const id = /^Question (\d+)/.exec(status)?.[1];
		if (id) questions.push(status);
		status = id
			? await call("shoot_answer", {
					question: Number(id),
					answer: "label",
					label: "Create project",
				})
			: await call("shoot_status");
	}
	t.diagnostic([...questions, status].join("\n"));
	const projectPath = /^Done\. The new project is (.+)\. The old one is unchanged/.exec(
		status,
	)?.[1];
	assert.ok(projectPath, "It was shot again");
	return { questions, projectPath };
}

test(
	"a demo can be shot again after the app changed",
	{ skip: process.env.SHOWRUN_DESKTOP_CONTROL_TEST !== "1", timeout: 420_000 },
	async (t) => {
		assert.ok(existsSync(path.join(root, "dist-electron/main.cjs")), "Build the app first");
		const work = await mkdtemp(path.join(tmpdir(), "showrun-shoot-again-"));
		const out = process.env.SHOWRUN_DESKTOP_CONTROL_OUT;
		if (out) await mkdir(out, { recursive: true });
		let taskbook = await startTaskbook(path.join(work, "taskbook"));
		const oldLog = taskbook.log;
		const showrun = await startShowrun(work);
		t.after(async () => {
			taskbook.stop();
			showrun.stop();
			await wait(500);
			if (out) {
				await writeFile(path.join(out, "showrun.log"), showrun.log());
				await cp(path.join(showrun.profile, "recordings"), path.join(out, "recordings"), {
					recursive: true,
				}).catch((error) => t.diagnostic(String(error)));
			}
			await rm(work, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
		});
		const call = await connectAgent(showrun);

		let first;
		let second;
		let shot;
		let saved;
		try {
			const untitled = await record(call, showrun);
			first = await readTake(untitled);
			await edit(first, oldLog);
			const project = path.join(path.dirname(untitled), "Taskbook tour.showrun");
			saved = {
				project,
				text: JSON.stringify({
					...first.project,
					projectId: undefined,
					history: undefined,
				}),
			};
			await writeFile(saved.project, saved.text);

			taskbook.stop();
			await wait(500);
			taskbook = await startTaskbook(path.join(work, "taskbook-2"), NEW_VERSION);
			const startedAt = Date.now();
			shot = await shootAgain(t, call, project);
			t.diagnostic(`Shot again in ${Math.round((Date.now() - startedAt) / 1000)} seconds`);
			second = await readTake(shot.projectPath);
			t.diagnostic(`Before: ${timesOf(first)}\nNow: ${timesOf(second)}`);
			const editor = await showrun.window("windowType=editor");
			await editor.getByText("Taskbook tour (take 2)", { exact: true }).waitFor();
			if (out) await editor.screenshot({ path: path.join(out, "second-take.png") });
		} catch (error) {
			const words = await call("read_screen").catch(String);
			t.diagnostic(
				`On the screen then:\n${words}\nShowrun said:\n${showrun.log().slice(-8000)}`,
			);
			throw error;
		}

		const [add, name, create, mistake, search, query] = first.acts;
		const now = (step) => second.acts.find(({ id }) => id === step.id);
		/** Whether something is as long before or after its step as it was. */
		const isOnStep = (step, was, is) => {
			const offset = Math.round(was - shownAt(first, eventOf(step)));
			const offsetNow = Math.round(is - shownAt(second, eventOf(now(step))));
			assert.ok(
				Math.abs(offsetNow - offset) < 200,
				`${step.label}: ${offset} ms after it before, ${offsetNow} ms now`,
			);
		};

		await t.test("the renamed button raised a question", () => {
			assert.equal(shot.questions.length, 1);
			assert.match(shot.questions[0], /“New project” isn't on the screen/);
			assert.match(shot.questions[0], /Is it called “Create project” now/);
			assert.ok(second.report.includes("“New project” is called “Create project” now."));
		});
		await t.test("Taskbook was used in the same way", async () => {
			const log = await readLines(taskbook.log);
			const all = (wanted) => log.filter(({ type }) => type === wanted);
			assert.deepEqual(
				all("click").map(({ on }) => on),
				["add", "create", "import", "search"],
			);
			assert.deepEqual(
				all("created").map((entry) => entry.name),
				["Website"],
			);
			assert.equal(
				all("input")
					.filter(({ on }) => on === "search")
					.pop()?.value,
				"web",
			);
			assert.ok(second.report.includes("All 6 steps are there again."));
		});
		await t.test("the first take is as it was", async () => {
			assert.equal(await readFile(saved.project, "utf8"), saved.text);
			assert.equal(path.basename(shot.projectPath), "Taskbook tour (take 2).showrun");
		});
		await t.test("what was cut out stays out, and the rest plays at its speed", () => {
			for (const step of first.acts) {
				// The typing begins right after the click before it.
				const inside = step === query ? 20 : -20;
				const clip = clipAt(second, eventOf(now(step)) + inside);
				const speed = step === mistake ? undefined : step === query ? 2 : 1;
				assert.equal(clip && speedOf(clip), speed, step.label ?? step.text);
			}
		});
		await t.test("the slower app doesn't make a longer video", () => {
			assert.ok(Math.abs(lengthOf(second) - lengthOf(first)) < 1000);
		});
		await t.test("zooms are on their steps and buttons", async () => {
			const zooms = second.editor.zoomRegions;
			assert.equal(zooms.length, 3);
			for (const [index, [step, id]] of [
				[add, "add"],
				[create],
				[search, "search"],
			].entries()) {
				const [was, is] = [first.editor.zoomRegions[index], zooms[index]];
				isOnStep(step, was.startMs, is.startMs);
				isOnStep(step, was.endMs, is.endMs);
				if (!id) continue;
				// Taskbook knows itself how far its button went.
				const [from, to] = [await placeOf(oldLog, id), await placeOf(taskbook.log, id)];
				const off = Math.hypot(
					is.focus.cx - was.focus.cx - (to.x + to.width / 2 - from.x - from.width / 2),
					is.focus.cy - was.focus.cy - (to.y + to.height / 2 - from.y - from.height / 2),
				);
				assert.ok(
					off < 0.025,
					`The zoom on “${step.label}” is ${off.toFixed(3)} beside it`,
				);
			}
		});
		await t.test("the note is still below its button", async () => {
			const [was] = first.editor.annotationRegions;
			const is = second.editor.annotationRegions.find(({ type }) => type === "text");
			isOnStep(add, was.startMs, is.startMs);
			const below = (note, button) => note.position.y / 100 - button.y - button.height;
			const button = await placeOf(taskbook.log, "add");
			const moved = below(is, button) - below(was, await placeOf(oldLog, "add"));
			assert.ok(Math.abs(moved) < 0.04, `It is ${moved.toFixed(3)} further away`);
			assert.ok(is.position.x >= 0 && is.position.x / 100 < button.x + button.width);
		});
		await t.test("the blur covers at least what it covered", () => {
			const [, was] = first.editor.annotationRegions;
			const covers = ({ type, startMs, endMs, position, size }) =>
				type === "blur" &&
				startMs === 0 &&
				endMs >= shownAt(second, eventOf(now(create))) &&
				position.x <= was.position.x + 0.01 &&
				position.y <= was.position.y + 0.01 &&
				position.x + size.width >= was.position.x + was.size.width - 0.01 &&
				position.y + size.height >= was.position.y + was.size.height - 0.01;
			assert.ok(second.editor.annotationRegions.some(covers));
			assert.ok(second.report.some((text) => /^Check that this blur covers/.test(text)));
		});
		await t.test("captions follow, and the old name in one is reported", () => {
			for (const [index, step] of [add, search].entries())
				isOnStep(
					step,
					shownAt(first, first.editor.autoCaptions[index].startMs),
					shownAt(second, second.editor.autoCaptions[index].startMs),
				);
			const old = /^The caption “Click New project\.” still says “New project”/;
			assert.ok(second.report.some((text) => old.test(text)));
		});
		await t.test("the music plays from the start to the end", () => {
			const [{ startMs, endMs }] = second.editor.audioRegions;
			assert.equal(startMs, 0);
			assert.ok(Math.abs(endMs - lengthOf(second)) < 1000);
		});
		await t.test("every step is in the finished video, in the same order", () => {
			const times = [add, name, create, search, query].map((step) =>
				shownAt(second, eventOf(now(step))),
			);
			assert.deepEqual(
				times,
				[...times].sort((a, b) => a - b),
			);
		});
	},
);
