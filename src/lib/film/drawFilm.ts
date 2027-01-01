import {
	ALL_FORMATS,
	Input,
	type InputVideoTrack,
	UrlSource,
	type VideoSample,
	VideoSampleSink,
} from "mediabunny";
import geistMore from "@/assets/fonts/geist/geist-latin-ext-wght-normal.woff2";
import geist from "@/assets/fonts/geist/geist-latin-wght-normal.woff2";
import {
	FILM_HEIGHT,
	type FilmClip,
	type FilmPlan,
	momentOf,
	type PlannedScene,
	sceneAt,
} from "@/shared/film";
import { findPiece } from "./findPiece";
import { Painter, type Picture } from "./painter";
import { createStage, type Props, shapeOf, viewOf } from "./scenes";
import { drawWords } from "./words";

// Draws the pictures of a film, one after the other or only one of them.

/** How long the shutter is open, as a share of the time of a picture. */
const SHUTTER = 0.55;

async function loadType() {
	const faces = [geist, geistMore].map(
		(url, index) =>
			new FontFace("Geist Film", `url(${url})`, {
				weight: "100 900",
				unicodeRange: index
					? "U+0100-02FF, U+1E00-1EFF, U+20A0-20C0"
					: "U+0000-00FF, U+0131, U+0152-0153, U+2000-206F, U+20AC, U+2122, U+2190-2193",
			}),
	);
	await Promise.all(faces.map((face) => face.load()));
	for (const face of faces) document.fonts.add(face);
}

/** What is open for the scene that is being drawn. */
type Set = {
	scene: PlannedScene;
	props: Props;
	next?: (now: number) => Promise<void>;
	close(): Promise<void>;
};

export async function createFilmDrawer(plan: FilmPlan, urlOf: (path: string) => Promise<string>) {
	await loadType();
	const scale = plan.height / FILM_HEIGHT;
	const width = plan.width / scale;
	const painter = new Painter(new OffscreenCanvas(1, 1), plan.width, plan.height, scale);
	const stage = createStage(width, plan.colors);
	const tracks = new Map<number, Promise<InputVideoTrack>>();
	const inputs: Input[] = [];
	const icons = await Promise.all(
		plan.pictures.map(async (url) => {
			const image = new Image();
			image.src = url;
			await image.decode();
			const canvas = new OffscreenCanvas(512, 512);
			canvas.getContext("2d")?.drawImage(image, 0, 0, 512, 512);
			return painter.load(canvas, { width: 512, height: 512 });
		}),
	);
	let app: Picture | undefined;
	let still: Picture | undefined;
	let set: Set | undefined;

	function trackOf(source: number) {
		const known = tracks.get(source);
		if (known) return known;
		const track = (async () => {
			const { path, name } = plan.sources[source];
			const input = new Input({
				formats: ALL_FORMATS,
				source: new UrlSource(await urlOf(path)),
			});
			inputs.push(input);
			const found = await input.getPrimaryVideoTrack();
			if (!found) throw new Error(`The recording of ${name} has no picture.`);
			return found;
		})();
		tracks.set(source, track);
		return track;
	}

	/** The part of a recording that its project shows. */
	function cropOf(sample: VideoSample, source: number) {
		const { crop } = plan.sources[source];
		const [width, height] = [sample.displayWidth, sample.displayHeight];
		return {
			isWhole: crop.x === 0 && crop.y === 0 && crop.width === 1 && crop.height === 1,
			x: Math.round(crop.x * width),
			y: Math.round(crop.y * height),
			width: Math.max(1, Math.round(crop.width * width)),
			height: Math.max(1, Math.round(crop.height * height)),
		};
	}

	/** Cut out before anything else sees it, so what a project cuts away is never in a film. */
	function cutOut(sample: VideoSample, source: number) {
		const { x, y, width, height } = cropOf(sample, source);
		const canvas = new OffscreenCanvas(width, height);
		const context = canvas.getContext("2d", { willReadFrequently: true });
		if (!context) throw new Error("This computer can't read a recording.");
		sample.draw(context, x, y, width, height, 0, 0, width, height);
		return { canvas, context, width, height };
	}

	/** The pictures of a clip, for moments that come in order. */
	async function openClip(clip: FilmClip, first: number, length: number) {
		const track = await trackOf(clip.source);
		const sink = new VideoSampleSink(track);
		const start = await track.getFirstTimestamp();
		const times: number[] = [];
		for (let now = first; now < length + 1; now += 1 / plan.fps)
			times.push(Math.max(start, momentOf(clip, now)));
		const samples = sink.samplesAtTimestamps(times);
		let [drawn, shown] = [0, Number.NaN];
		return {
			async next(now: number) {
				const wanted = Math.round((now - first) * plan.fps) + 1;
				let sample: VideoSample | null = null;
				while (drawn < wanted) {
					sample?.close();
					const { value, done } = await samples.next();
					if (done) break;
					sample = value;
					drawn++;
				}
				if (sample && sample.timestamp !== shown) {
					shown = sample.timestamp;
					if (cropOf(sample, clip.source).isWhole) {
						const frame = sample.toVideoFrame();
						const size = { width: sample.displayWidth, height: sample.displayHeight };
						app = painter.load(frame, size, app);
						frame.close();
					} else {
						const { canvas, width, height } = cutOut(sample, clip.source);
						app = painter.load(canvas, { width, height }, app);
					}
				}
				sample?.close();
			},
			close: async () => void (await samples.return?.(undefined)),
		};
	}

	/** What the recording looks like while its button can still be pressed. */
	async function pieceOf(scene: Extract<PlannedScene, { kind: "step" }>) {
		const track = await trackOf(scene.clip.source);
		const shows =
			scene.press === undefined
				? scene.clip.moments[scene.clip.moments.length - 1].shows
				: Math.max(0, momentOf(scene.clip, scene.press) - 0.3);
		const sample = await new VideoSampleSink(track).getSample(shows);
		if (!sample) throw new Error("A recording has nothing at this moment.");
		const { canvas, context, width, height } = cutOut(sample, scene.clip.source);
		sample.close();
		const pixels = context.getImageData(0, 0, width, height);
		still = painter.load(canvas, { width, height }, still);
		return { still, piece: findPiece(pixels, scene.box, scene.lifts) };
	}

	async function open(scene: PlannedScene, now: number): Promise<Set> {
		await set?.close();
		const shape = shapeOf(scene, width);
		const load = (canvas: OffscreenCanvas) =>
			painter.load(canvas, { width: canvas.width, height: canvas.height }, undefined, true);
		// Words come toward the camera, so they need more pixels than they end with.
		const words = (text: string, other: Partial<typeof shape> = {}, weight = 640) =>
			drawWords(text, { ...shape, ...other } as typeof shape, weight, scale * 1.25, load);
		const props: Props = {};
		if (scene.kind === "end") {
			props.title = words(scene.name);
			if (scene.line)
				props.line = words(
					scene.line,
					{ width: width - 500, height: 120, size: 62 } as never,
					460,
				);
			if (scene.link)
				props.link = words(
					scene.link,
					{ width: width - 500, height: 60, size: 40 } as never,
					560,
				);
			if (scene.icon !== undefined) props.icon = icons[scene.icon];
		} else if (scene.text) props.title = words(scene.text);
		const clip = "clip" in scene ? await openClip(scene.clip, now, scene.length) : undefined;
		if (scene.kind === "step") Object.assign(props, await pieceOf(scene));
		const blocks = [props.title, props.line, props.link];
		return {
			scene,
			props,
			next: clip?.next,
			async close() {
				await clip?.close();
				for (const word of blocks.flatMap((block) => block?.words ?? []))
					painter.forget(word.picture);
			},
		};
	}

	return {
		/** Draws a picture of the film into bytes: red, green, blue and nothing. */
		async draw(frame: number, into: Uint8Array): Promise<void> {
			const time = frame / plan.fps;
			const scene = sceneAt(plan.scenes, time);
			const now = time - scene.start;
			if (set?.scene !== scene) set = await open(scene, now);
			await set.next?.(now);
			const props = { ...set.props, app };
			painter.paint((share) =>
				viewOf(scene, now + (share * SHUTTER) / plan.fps, props, stage),
			);
			painter.read(into);
		},
		async close() {
			await set?.close();
			set = undefined;
			for (const input of inputs) input.dispose();
		},
	};
}
