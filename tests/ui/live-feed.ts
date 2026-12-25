import { CameraPictures } from "../../src/components/live/liveCamera";
import { LiveFeed } from "../../src/components/live/liveFeed";
import { loadLiveLook } from "../../src/components/live/liveLook";
import { PointerSearch } from "../../src/components/live/pointerSearch";
import type { LivePoint } from "../../src/shared/live";

// A shared window that is one plain color, which changes when a test says so.
const source = document.createElement("canvas");
source.width = 640;
source.height = 360;
const paint = source.getContext("2d")!;
let color = "rgb(0, 0, 255)";
let isStill = false;
let stripes = false;
/** The system's pointer, if it is in the picture. */
let arrow: { x: number; y: number } | null = null;
/** What the feed showed last. */
let seenPicture: CanvasRenderingContext2D;
setInterval(() => {
	if (isStill) return;
	paint.fillStyle = color;
	paint.fillRect(0, 0, source.width, source.height);
	if (stripes)
		for (let x = 0; x < source.width; x += 8) {
			paint.fillStyle = x % 16 ? "white" : "black";
			paint.fillRect(x, 0, 8, source.height);
		}
	if (arrow) {
		paint.fillStyle = "white";
		paint.fillRect(arrow.x, arrow.y, 10, 16);
	}
}, 1000 / 30);

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What the feed showed, picture by picture. */
type Seen = { atMs: number; red: number; blue: number; width: number };

async function open() {
	const look = await loadLiveLook("window");
	const feed = await LiveFeed.open({
		...look,
		width: 640,
		height: 360,
		wallpaper: "#000000",
		padding: 10,
		showShadow: false,
		zoomsOnClick: true,
	});
	const seen: Seen[] = [];
	const errors: string[] = [];
	const reader = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
	seenPicture = reader;
	reader.canvas.width = 640;
	reader.canvas.height = 360;
	feed.onError = (error) => errors.push(String(error));
	feed.onDraw = (canvas) => {
		const [from, to] = [feed.placeOf({ x: 0, y: 0 }), feed.placeOf({ x: 1, y: 0 })];
		// Without a picture there is only the background.
		if (!from || !to) return;
		reader.drawImage(canvas, 0, 0);
		const [red, , blue] = reader.getImageData(320, 180, 1, 1).data;
		seen.push({ atMs: Date.now(), red, blue, width: to.x - from.x });
	};
	const first = new Promise((resolve) => {
		feed.onFirstFrame = resolve;
	});
	feed.show(source.captureStream(30).getVideoTracks()[0]);
	await first;
	return { feed, seen, errors };
}

const point = (interactionType: LivePoint["interactionType"], cx = 0.1, cy = 0.1): LivePoint => ({
	atMs: Date.now(),
	cx,
	cy,
	interactionType,
	...(interactionType === "click" || interactionType === "mouseup" ? { mouseButton: 1 } : {}),
});

const tests = {
	/** How long a new color takes to come through. */
	async delay(delayMs: number) {
		const { feed, seen, errors } = await open();
		feed.delay(delayMs);
		await wait(delayMs + 500);
		color = "rgb(255, 0, 0)";
		const changedAtMs = Date.now();
		await wait(delayMs + 700);
		feed.close();
		const first = seen.find(({ atMs, red }) => atMs > changedAtMs && red > 200);
		const lastOld = [...seen].reverse().find(({ blue }) => blue > 200);
		return {
			errors,
			newAfterMs: (first?.atMs ?? Number.NaN) - changedAtMs,
			oldUntilMs: (lastOld?.atMs ?? Number.NaN) - changedAtMs,
		};
	},

	/** Something private is there while the picture is held. */
	async hold(delayMs: number) {
		const { feed, seen, errors } = await open();
		feed.delay(delayMs);
		await wait(delayMs + 500);
		feed.hold(true);
		const heldAtMs = Date.now();
		await wait(50);
		const before = seen.length;
		color = "rgb(255, 0, 0)";
		feed.addPoints([point("move"), point("click")]);
		await wait(900);
		const whileHeld = seen.length - before;
		color = "rgb(0, 0, 255)";
		await wait(200);
		feed.hold(false);
		await wait(delayMs + 700);
		feed.close();
		const after = seen.filter(({ atMs }) => atMs > heldAtMs);
		return {
			errors,
			whileHeld,
			drawnAfter: after.length,
			mostRed: Math.max(...after.map(({ red }) => red)),
			widths: after.map(({ width }) => width),
		};
	},

	/** Someone draws a box over the left half of black and white stripes. */
	async blur() {
		stripes = true;
		const { feed, seen, errors } = await open();
		const contrast = async (where: number) => {
			await wait(400);
			const place = feed.placeOf({ x: where, y: 0.5 })!;
			const { data } = seenPicture.getImageData(Math.round(place.x) - 12, 180, 24, 1);
			const reds = [...data].filter((_, index) => index % 4 === 0);
			return Math.max(...reds) - Math.min(...reds);
		};
		const before = await contrast(0.25);
		const drawnIn = { ...feed.size };
		feed.blur([{ id: "a", x: 0, y: 0, width: 0.5, height: 1, drawnIn }]);
		const [blurred, beside] = [await contrast(0.25), await contrast(0.75)];
		// The app leaves everything where it was from the left.
		source.width = 400;
		await wait(300);
		const smaller = [await contrast(0.3), await contrast(0.7)];
		feed.blur([]);
		const after = await contrast(0.25);
		feed.close();
		return { errors, pictures: seen.length, before, blurred, beside, smaller, after };
	},

	/** What a camera gets of it. */
	async camera() {
		const { feed, errors } = await open();
		const sent: { width: number; red: number; blue: number }[] = [];
		const pictures = new CameraPictures((picture) => {
			const middle = (90 * 320 + 160) * 4;
			sent.push({
				width: picture.length / 4 / 180,
				red: picture[middle],
				blue: picture[middle + 2],
			});
		});
		feed.onDraw = (canvas, _tookMs, isRepeat) => {
			if (!isRepeat) pictures.take(canvas);
		};
		await wait(300);
		const without = sent.length;
		// Nothing changes, so there is nothing new to draw when the camera starts.
		if (pictures.follow({ name: "Showrun Camera", width: 320, height: 180 })) feed.drawAgain();
		await wait(500);
		const whileStill = sent.length;
		color = "rgb(255, 0, 0)";
		await wait(500);
		pictures.follow(null);
		const { length } = sent;
		await wait(300);
		feed.close();
		return { errors, without, whileStill, sent, after: sent.length - length };
	},

	/** Whether it is noticed that the system's pointer is missing in the picture, or not. */
	async findPointer(isInPicture: boolean) {
		const { feed, errors } = await open();
		const search = new PointerSearch((area) => feed.read(area));
		const looks = setInterval(() => search.look(feed.pointerPlace, Date.now()), 100);
		feed.addPoints([{ ...point("move"), cursorVisible: true }]);
		for (const [cx, cy] of [
			[0.2, 0.3],
			[0.7, 0.3],
			[0.4, 0.8],
			[0.9, 0.6],
		]) {
			feed.addPoints([point("move", cx, cy)]);
			if (isInPicture) arrow = { x: cx * source.width, y: cy * source.height };
			await wait(900);
		}
		clearInterval(looks);
		feed.close();
		return { errors, isMissing: search.isMissing };
	},

	/** A click brings the camera closer, and rest takes it back. */
	async zoom(delayMs: number) {
		const { feed, seen, errors } = await open();
		feed.delay(delayMs);
		feed.addPoints([{ ...point("move"), cursorVisible: true }]);
		await wait(delayMs + 500);
		isStill = true;
		const clickedAtMs = Date.now();
		feed.addPoints([point("click")]);
		await wait(60);
		feed.addPoints([point("mouseup")]);
		await wait(4600 + delayMs);
		const isStillDrawing = seen[seen.length - 1].atMs > Date.now() - 200;
		feed.close();
		const [{ width: wide }] = seen;
		const closer = seen.filter(({ width }) => width > wide * 1.02);
		return {
			errors,
			firstAfterMs: closer[0].atMs - clickedAtMs,
			backAfterMs: closer[closer.length - 1].atMs - clickedAtMs,
			closest: Math.max(...seen.map(({ width }) => width)) / wide,
			last: seen[seen.length - 1].width / wide,
			isStillDrawing,
		};
	},
};

declare global {
	interface Window {
		liveFeedTests: typeof tests;
	}
}
window.liveFeedTests = tests;
