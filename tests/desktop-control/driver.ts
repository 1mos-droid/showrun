// Drives Taskbook through the same desktop control agents use, and writes down
// what worked. Every check runs, whatever happened before it: a run on another
// system is expensive, so one run should tell as much as it can.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { app, nativeImage, screen, systemPreferences } from "electron";
import type { AgentDesktop } from "../../electron/agent/electronDesktop";
import { createAgentDesktop } from "../../electron/agent/platformDesktop";
import {
	ensureMacInputBinary,
	ensureNativeWindowListBinary,
} from "../../electron/ipc/paths/binaries";

type Box = { x: number; y: number; width: number; height: number };
type Entry = { t: number; type: string; [key: string]: unknown };

const {
	log: logFile,
	out,
	root,
} = JSON.parse(process.env.DRIVER ?? "{}") as { log: string; out: string; root: string };
// The app finds its native helpers next to its own code.
app.getAppPath = () => root;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const command = process.platform === "darwin" ? "cmd" : "ctrl";

function entries(since = 0): Entry[] {
	if (!existsSync(logFile)) return [];
	return readFileSync(logFile, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Entry)
		.filter((entry) => entry.t >= since);
}

/** Waits for something to show up in Taskbook's own log. */
async function heard<T>(what: string, find: (entries: Entry[]) => T | undefined, since: number) {
	for (let i = 0; i < 40; i++) {
		const found = find(entries(since));
		if (found !== undefined) return found;
		await wait(50);
	}
	const seen = entries(since)
		.filter((entry) => entry.type !== "layout" && entry.type !== "mousemove")
		.map((entry) => `${entry.type}:${String(entry.key ?? entry.on ?? "")}`);
	throw new Error(
		`Taskbook never saw ${what}. It saw: ${seen.slice(-12).join(", ") || "nothing"}`,
	);
}

function boxOf(id: string): Box {
	const layout = entries().findLast((entry) => entry.type === "layout");
	const box = (layout?.elements as Record<string, Box> | undefined)?.[id];
	if (!box) throw new Error(`Taskbook shows no "${id}"`);
	return box;
}
const middle = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const near = (a: { x: number; y: number }, b: { x: number; y: number }, slack = 2) =>
	Math.abs(a.x - b.x) <= slack && Math.abs(a.y - b.y) <= slack;
const at = (entry: Entry) => ({ x: Number(entry.x), y: Number(entry.y) });

type Result = { name: string; ok: boolean; detail: string; ms: number };
const results: Result[] = [];
async function check(name: string, work: () => Promise<string | void>) {
	const started = Date.now();
	let result: Result;
	try {
		result = { name, ok: true, detail: (await work()) || "", ms: 0 };
	} catch (error) {
		result = { name, ok: false, detail: String((error as Error).message ?? error), ms: 0 };
	}
	result.ms = Date.now() - started;
	results.push(result);
	console.log(`${result.ok ? "ok  " : "FAIL"} ${name} (${result.ms} ms) ${result.detail}`);
	writeFileSync(path.join(out, "report.json"), JSON.stringify(results, null, "\t"));
}
function expect(ok: unknown, message: string): asserts ok {
	if (!ok) throw new Error(message);
}

async function clickOn(desktop: AgentDesktop, id: string) {
	const since = Date.now();
	await desktop.moveTo(middle(boxOf(id)));
	await desktop.click("left", 1);
	await heard(
		`a click on ${id}`,
		(log) => log.find((e) => e.type === "click" && e.on === id),
		since,
	);
}

async function drive() {
	const desktop = createAgentDesktop();
	expect(desktop, "No desktop control fits this session");
	writeFileSync(
		path.join(out, "system.json"),
		JSON.stringify(
			{
				desktop: desktop.name,
				displays: screen.getAllDisplays(),
				versions: process.versions,
			},
			null,
			"\t",
		),
	);
	let monitor = await desktop.monitor();

	if (process.platform === "darwin") {
		// Compiled on this machine the first time, unless a build came with them.
		await check("builds the macOS helpers", async () => {
			await ensureMacInputBinary();
			const windowList = await ensureNativeWindowListBinary();
			const listed = spawnSync(windowList, { encoding: "utf8", timeout: 30_000 });
			expect(listed.status === 0, `listing windows failed: ${listed.stderr}`);
		});
		await check("has the permissions macOS asks for", async () => {
			const control = systemPreferences.isTrustedAccessibilityClient(false);
			const recording = systemPreferences.getMediaAccessStatus("screen");
			expect(
				control && recording === "granted",
				`Accessibility: ${control}, Screen Recording: ${recording}`,
			);
		});
	}
	await check("finds the screen", async () => {
		const monitors = await desktop.monitors();
		monitor = await desktop.monitor();
		expect(monitor.width >= 640 && monitor.height >= 480, `odd size ${monitor.width}`);
		return `${monitors.length} screen(s), ${monitor.name}, ${monitor.width} x ${monitor.height}`;
	});
	await check("takes a screenshot", async () => {
		const png = await desktop.screenshot(monitor);
		writeFileSync(path.join(out, "before.png"), png);
		const image = nativeImage.createFromBuffer(png);
		const { width, height } = image.getSize();
		expect(
			Math.abs(width - monitor.width * monitor.imageScale) <= 1,
			`${width} pixels wide for a ${monitor.width} wide screen`,
		);
		const pixels = image.toBitmap();
		const colors = new Set<number>();
		for (let i = 0; i < pixels.length && colors.size < 50; i += 4 * 97)
			colors.add(pixels.readUInt32LE(i));
		expect(colors.size > 5, `the picture is nearly empty (${colors.size} colours)`);
		return `${width} x ${height}`;
	});
	let address = "";
	await check("lists the window", async () => {
		const windows = await desktop.windows();
		const found = windows.find((window) => window.title.includes("Taskbook"));
		expect(found, `only saw: ${windows.map((w) => w.title || w.appClass).join(" | ")}`);
		address = found.address;
		return `${found.title} (${found.appClass || "no app name"}), ${address}`;
	});
	await check("brings the window forward", async () => {
		expect(address, "no window to bring forward");
		await desktop.focusWindow(address);
	});
	await check("knows where the window is", async () => {
		const place = await desktop.windowBounds?.(address);
		expect(place, "no position");
		const layout = entries().findLast((entry) => entry.type === "layout");
		const real = layout?.bounds as Box;
		// The title bar and the edges belong to the window, but not to the page in it.
		const edges = [
			real.x - place.x,
			real.y - place.y,
			place.x + place.width - real.x - real.width,
			place.y + place.height - real.y - real.height,
		];
		const text = (box: Box) => `${box.x}, ${box.y}, ${box.width} x ${box.height}`;
		expect(
			edges.every((edge) => edge >= -1 && edge <= 60),
			`it says ${text(place)}, but the page is at ${text(real)}`,
		);
		return text(place);
	});
	await check("moves the pointer smoothly", async () => {
		const target = middle(boxOf("import"));
		await desktop.moveTo({ x: target.x - 300, y: target.y + 240 });
		const since = Date.now();
		await desktop.moveTo(target);
		const moves = await heard(
			"the pointer arrive",
			(log) => {
				const seen = log.filter((entry) => entry.type === "mousemove");
				return seen.length && near(at(seen.at(-1) as Entry), target) ? seen : undefined;
			},
			since,
		);
		expect(moves.length >= 5, `only ${moves.length} moves on the way`);
		const cursor = await desktop.cursor();
		expect(near(cursor, target), `the desktop says ${cursor.x}, ${cursor.y}`);
		return `${moves.length} moves over ${moves.at(-1)!.t - moves[0].t} ms`;
	});
	await check("clicks", async () => {
		const since = Date.now();
		const target = middle(boxOf("import"));
		await desktop.moveTo(target);
		await desktop.click("left", 1);
		const click = await heard("a click", (log) => log.find((e) => e.type === "click"), since);
		expect(click.on === "import", `it landed on ${click.on}`);
		expect(near(at(click), target), `it landed at ${click.x}, ${click.y}`);
	});
	await check("double-clicks", async () => {
		const since = Date.now();
		await desktop.moveTo(middle(boxOf("row-1")));
		await desktop.click("left", 2);
		await heard("a double click", (log) => log.find((e) => e.type === "dblclick"), since);
	});
	await check("right-clicks", async () => {
		const since = Date.now();
		await desktop.moveTo(middle(boxOf("row-2")));
		await desktop.click("right", 1);
		await heard("a right click", (log) => log.find((e) => e.type === "contextmenu"), since);
	});
	await check("middle-clicks", async () => {
		const since = Date.now();
		// Not in the list: on Windows a middle click there starts Chromium's autoscroll,
		// which takes the next wheel turn and click for itself.
		await desktop.moveTo(middle(boxOf("status")));
		await desktop.click("middle", 1);
		await heard(
			"a middle click",
			(log) => log.find((e) => e.type === "mousedown" && e.button === 1),
			since,
		);
	});
	await check("scrolls down and up", async () => {
		await desktop.moveTo(middle(boxOf("row-3")));
		const since = Date.now();
		await desktop.scroll(0, 3);
		const down = await heard(
			"the list scroll down",
			(log) => log.findLast((e) => e.type === "scroll" && Number(e.top) > 0),
			since,
		);
		await wait(500);
		await desktop.scroll(0, -5);
		await heard(
			"the list scroll back",
			(log) => (log.findLast((e) => e.type === "scroll")?.top === 0 ? true : undefined),
			since,
		);
		return `3 notches moved it ${Math.round(Number(down.top))} points`;
	});
	await check("drags", async () => {
		const box = boxOf("size");
		const y = box.y + box.height / 2;
		const since = Date.now();
		await desktop.drag({ x: box.x + 8, y }, { x: box.x + box.width * 0.75, y });
		const value = await heard(
			"the slider move",
			(log) => {
				const last = log.findLast((e) => e.type === "input" && e.on === "size");
				return last && Number(last.value) > 60 ? Number(last.value) : undefined;
			},
			since,
		);
		const held = entries(since).filter((e) => e.type === "mousemove" && e.buttons === 1);
		expect(held.length >= 4, `only ${held.length} moves with the button down`);
		await desktop.drag({ x: box.x + box.width * 0.75, y }, { x: box.x + 4, y });
		return `slider at ${value}, ${held.length} moves with the button down`;
	});

	const typed = async (id: string, text: string) => {
		const since = Date.now();
		await desktop.typeText(text);
		return heard(
			`"${text}" in ${id}`,
			(log) => {
				const last = log.findLast((e) => e.type === "input" && e.on === id);
				return last?.value === text ? text : undefined;
			},
			since,
		).catch((error) => {
			const last = entries(since).findLast((e) => e.type === "input" && e.on === id);
			throw new Error(last ? `it reads "${last.value}"` : (error as Error).message);
		});
	};
	const clear = async () => {
		await desktop.pressKeys(`${command}+a`);
		await desktop.pressKeys("backspace");
		await wait(150);
	};
	await check("types text", async () => {
		await clickOn(desktop, "search");
		return typed("search", "Hello, World! 100% (a_b) #1");
	});
	await check("presses shortcuts", async () => {
		const since = Date.now();
		await clear();
		await heard(
			"the field empty",
			(log) =>
				log.findLast((e) => e.type === "input" && e.on === "search")?.value === ""
					? true
					: undefined,
			since,
		);
		const chords: Array<[string, (e: Entry) => boolean]> = [
			["left", (e) => e.key === "ArrowLeft"],
			["end", (e) => e.key === "End"],
			["shift+tab", (e) => e.key === "Tab" && e.shift === true],
			["f6", (e) => e.key === "F6"],
			["ctrl+shift+k", (e) => /^k$/i.test(String(e.key)) && !!e.ctrl && !!e.shift],
		];
		const missed: string[] = [];
		for (const [chord, matches] of chords) {
			const from = Date.now();
			await desktop.pressKeys(chord);
			await heard(
				chord,
				(log) => log.find((e) => e.type === "keydown" && matches(e)),
				from,
			).catch((error) => missed.push((error as Error).message));
		}
		expect(!missed.length, missed.join(" / "));
	});
	await check("types accents, other scripts and emoji", async () => {
		await clickOn(desktop, "search");
		const wrong: string[] = [];
		for (const text of ["Café Übergröße", "日本語", "Привет", "🎬 ok"]) {
			await clear();
			await typed("search", text).catch((error) =>
				wrong.push(`${text}: ${(error as Error).message}`),
			);
		}
		await clear();
		expect(!wrong.length, wrong.join(" / "));
	});
	await check("fills in a dialog", async () => {
		const since = Date.now();
		await clickOn(desktop, "add");
		await heard("the dialog", (log) => log.find((e) => e.type === "opened"), since);
		await wait(200);
		await typed("name", "Website");
		await desktop.pressKeys("enter");
		await heard("the new project", (log) => log.find((e) => e.type === "created"), since);
		await wait(300);
		writeFileSync(path.join(out, "after.png"), await desktop.screenshot(monitor));
	});
	desktop.close?.();
}

app.setName("Showrun");
app.dock?.hide();
app.on("window-all-closed", () => undefined);
app.whenReady()
	.then(drive)
	.catch((error) => {
		appendFileSync(path.join(out, "failed.txt"), String(error?.stack ?? error));
		console.error(error);
	})
	.finally(() => app.exit(0));
