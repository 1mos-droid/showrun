// For one run on each system: which way of capturing leaves the pointer out?
import { writeFileSync } from "node:fs";
import path from "node:path";
import { app, BrowserWindow, desktopCapturer, session } from "electron";
import { createAgentDesktop } from "../../electron/agent/platformDesktop";
import { ensureMacInputBinary } from "../../electron/ipc/paths/binaries";

const { root, work } = JSON.parse(process.env.WAYS ?? "{}") as { root: string; work: string };
app.getAppPath = () => root;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const PAGE = `<video autoplay muted></video><script>
let stream, last; const video = document.querySelector("video");
const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
async function begin(api, cursor, id) {
	const devices = navigator.mediaDevices;
	stream = api === "user"
		? await devices.getUserMedia({ audio: false, video: { mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: id, maxFrameRate: 30 } } })
		: await devices.getDisplayMedia({ audio: false, video: { cursor, frameRate: 30 } });
	video.srcObject = stream;
	const { cursor: said, width, height, displaySurface } = stream.getVideoTracks()[0].getSettings();
	return JSON.stringify({ said, width, height, displaySurface });
}
function look() {
	paint.canvas.width = video.videoWidth; paint.canvas.height = video.videoHeight;
	paint.drawImage(video, 0, 0);
	const now = paint.getImageData(0, 0, video.videoWidth, video.videoHeight).data;
	let count = 0;
	if (last && last.length === now.length) for (let at = 0; at < now.length; at += 4) if (Math.abs(now[at] - last[at]) > 60) count++;
	last = now;
	return count + " of " + video.videoWidth + "x" + video.videoHeight;
}
function end() { stream?.getTracks().forEach((track) => track.stop()); }
</script>`;

void app.whenReady().then(async () => {
	const desktop = createAgentDesktop();
	if (!desktop) throw new Error("No desktop control fits this session");
	if (process.platform === "darwin") await ensureMacInputBinary();
	const page = path.join(work, "ways.html");
	writeFileSync(page, PAGE);
	const eye = new BrowserWindow({
		...{ x: 700, y: 500, width: 260, height: 180 },
		webPreferences: { backgroundThrottling: false },
	});
	await eye.loadFile(page);
	const found = (await desktop.windows()).find(({ title }) => title.includes("Taskbook"));
	if (found) await desktop.focusWindow(found.address);
	// A click brings it to the front for sure.
	await desktop.moveTo({ x: 130, y: 440 });
	await desktop.click("left", 1);
	await wait(500);
	const sources = await desktopCapturer.getSources({ types: ["window", "screen"] });
	const shared = [
		sources.find(({ name }) => name.includes("Taskbook")),
		sources.find(({ id }) => id.startsWith("screen:")),
	];
	let chosen: Electron.DesktopCapturerSource | undefined;
	session.defaultSession.setDisplayMediaRequestHandler((_request, answer) =>
		answer(chosen ? { video: { id: chosen.id, name: chosen.name } } : {}),
	);
	const run = (code: string) =>
		eye.webContents.executeJavaScript(code, true).catch((error) => `FAILED ${error.message}`);
	for (const source of shared)
		for (const [api, cursor] of [
			["user", "never"],
			["display", "never"],
			["display", "always"],
		]) {
			if (!source) {
				console.log("[ways] a source is missing");
				continue;
			}
			chosen = source;
			await desktop.moveTo({ x: 130, y: 620 });
			const said = await run(
				`begin(${JSON.stringify(api)}, ${JSON.stringify(cursor)}, ${JSON.stringify(source.id)})`,
			);
			await wait(1200);
			await run("look()");
			await desktop.moveTo({ x: 130, y: 440 });
			await wait(900);
			console.log(
				`[ways] ${source.id.split(":")[0]} ${api} ${cursor}: ${await run("look()")} | ${said}`,
			);
			await run("end()");
		}
	const [screen] = await desktopCapturer.getSources({
		types: ["screen"],
		thumbnailSize: { width: 1024, height: 768 },
	});
	writeFileSync(path.join(root, "desktop-control-results", "ways.png"), screen.thumbnail.toPNG());
	app.quit();
});
