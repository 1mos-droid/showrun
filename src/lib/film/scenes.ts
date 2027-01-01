import {
	type EndScene,
	FILM_HEIGHT,
	type FilmColors,
	type FilmTone,
	type PlannedScene,
	type RevealScene,
	type SayScene,
	type StepScene,
} from "@/shared/film";
import type { Piece } from "./findPiece";
import { clamp, during, leave, mix, push, settle, spring, swing } from "./motion";
import type { Backdrop, Color, Picture, Sheet, View } from "./painter";
import { type Matrix, multiply, place, shifted } from "./space";
import type { LaidBlock } from "./words";

// What each scene of a film looks like at a moment. Nothing here knows about
// files or the clock, so the same moment always gives the same picture.

/** What a scene needs beside its plan. */
export type Props = {
	/** The recording as it looks at this moment. */
	app?: Picture;
	piece?: Piece;
	/** The recording just before something is pressed. */
	still?: Picture;
	title?: LaidBlock;
	line?: LaidBlock;
	link?: LaidBlock;
	icon?: Picture;
};

export type Stage = { width: number; colors: Record<FilmTone, Color> };

export function readColor(text: string): Color {
	const hex = text.replace("#", "");
	const full = hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex;
	return [0, 2, 4].map(
		(at) => Number.parseInt(full.slice(at, at + 2), 16) / 255,
	) as unknown as Color;
}

export const createStage = (width: number, colors: FilmColors): Stage => ({
	width,
	colors: {
		dark: readColor(colors.dark),
		light: readColor(colors.light),
		accent: readColor(colors.accent),
	},
});

const WHITE: Color = [1, 1, 1];
const blend = (one: Color, other: Color, share: number): Color =>
	one.map((value, index) => mix(value, other[index], share)) as unknown as Color;
/** How bright a colour looks, from 0 to 1. */
const bright = ([red, green, blue]: Color) => 0.299 * red + 0.587 * green + 0.114 * blue;

/** How much light a colour gives, as the eye takes it. */
const lightOf = (color: Color) => {
	const [red, green, blue] = color.map((value) =>
		value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
	);
	return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};
/** As much contrast as letters need, by the rules for the web. */
const READABLE = 4.5;

/** The accent on a dark background, as much lighter as it needs to be read. */
function lighterOn(back: Color, accent: Color): Color {
	for (let share = clamp(0.55 - bright(accent)) * 0.7; ; share += 0.03) {
		const color = blend(accent, WHITE, Math.min(1, share));
		if (share >= 1 || (lightOf(color) + 0.05) / (lightOf(back) + 0.05) >= READABLE)
			return color;
	}
}

/** The colours of a scene on its background. */
function inksOf({ colors }: Stage, tone: FilmTone) {
	const back = colors[tone];
	const isLight = bright(back) > 0.6;
	const text = isLight ? colors.dark : WHITE;
	// On its own colour an accent would be lost.
	const accent =
		tone === "accent" ? text : isLight ? colors.accent : lighterOn(back, colors.accent);
	return { back, isLight, text, accent };
}

function backdropOf(stage: Stage, tone: FilmTone, now: number, x = 0.5, y = 0.5): Backdrop {
	const { back, isLight } = inksOf(stage, tone);
	const glow =
		tone === "accent"
			? blend(back, WHITE, 0.16)
			: isLight
				? WHITE
				: blend(back, stage.colors.accent, 0.13);
	return { color: back, glow, x: x + Math.sin(now * 0.4) * 0.05, y };
}

/** The time that a scene takes to go, which ends in the cut. */
const LEAVE_S = 0.2;
const leaving = ({ length }: PlannedScene, now: number) =>
	leave(during(now, length - LEAVE_S, LEAVE_S));

/** Every word comes from in front of the picture and lands, one after the other. */
function wordsIn(
	block: LaidBlock,
	on: Matrix,
	now: number,
	{ every, text, accent }: { every: number; text: Color; accent: Color },
): Sheet[] {
	return block.words.map((word, index) => {
		const since = now - index * every;
		const come = settle(during(since, 0, 0.5));
		return {
			on: shifted(on, 0, mix(block.size * 0.5, 0, come), mix(420, 0, come)),
			x: word.x,
			y: word.y,
			width: word.width,
			height: word.height,
			picture: word.picture,
			color: word.isAccent ? accent : text,
			opacity: clamp(since / 0.1),
			blur: mix(14, 0, clamp(come * 1.15)),
		};
	});
}

function say(scene: SayScene, now: number, props: Props, stage: Stage): View {
	const { text, accent } = inksOf(stage, scene.tone);
	const out = leaving(scene, now);
	const on = place(
		{ x: 0, y: 0, z: now * 26 + out * 900 },
		{ y: mix(-5, 4, now / scene.length), x: mix(4, -1, now / scene.length) },
	);
	// A film begins with something to see.
	const since = scene.start === 0 ? now + 0.16 : now;
	const sheets = props.title
		? wordsIn(props.title, on, since, {
				every: Math.min(scene.beat / 2, (scene.length * 0.45) / props.title.words.length),
				text,
				accent,
			})
		: [];
	for (const sheet of sheets) sheet.opacity = (sheet.opacity ?? 1) * (1 - out);
	return { backdrop: backdropOf(stage, scene.tone, now), sheets };
}

/** The whole app as a thin sheet with a shadow. It is this many points wide at its own size. */
const APP_WIDTH = 1500;

function appSheets(
	app: Picture,
	on: Matrix,
	options: { shadow?: number; focus?: Sheet["focus"]; light?: number; opacity?: number } = {},
): Sheet[] {
	const size = { width: APP_WIDTH, height: (APP_WIDTH * app.height) / app.width };
	const { shadow = 0.5, focus, light, opacity = 1 } = options;
	return [
		{
			on: shifted(on, 0, 70, -60),
			x: 0,
			y: 0,
			...size,
			radius: 40,
			shadow: 130,
			opacity: shadow * opacity,
		},
		{ on, x: 0, y: 0, ...size, radius: 16, picture: app, rim: 0.7, focus, light, opacity },
	];
}

const heightOf = (app: Picture) => (APP_WIDTH * app.height) / app.width;

/** Turns the app so that a place on it comes to the middle. */
function aimed(on: Matrix, app: Picture, x: number, y: number): Matrix {
	return shifted(on, (0.5 - x) * APP_WIDTH, (0.5 - y) * heightOf(app));
}

function reveal(scene: RevealScene, now: number, props: Props, stage: Stage): View {
	const { app, title } = props;
	const { text, accent } = inksOf(stage, scene.tone);
	if (!app) return { backdrop: backdropOf(stage, scene.tone, now), sheets: [] };
	// On a beat, the camera goes from close by to the whole app.
	const { turn } = scene;
	const back = swing(during(now, turn - 0.4, 0.95));
	const out = leaving(scene, now);
	const near = scene.near ?? { x: 0.3, y: 0.3, width: 0, height: 0 };
	const along = now / turn;
	const spot = {
		x: mix(near.x + near.width / 2 + mix(-0.14, 0.05, along), 0.5, back),
		y: mix(clamp(near.y + near.height / 2, 0.16, 0.7) + mix(0.16, -0.02, along), 0.5, back),
	};
	const hasText = Boolean(title);
	const come = settle(during(now, 0, 0.7));
	const drift = now - turn;
	const on = aimed(
		place(
			{
				x: 0,
				y: mix(mix(260, 0, come), hasText ? 300 : 20, back),
				z: mix(330, hasText ? -40 : -120, back) + out * 700,
			},
			{
				x: mix(48, 21 - drift * 2.6, back),
				y: mix(mix(-26, -12, along), 15 - drift * 5.5, back),
				z: mix(mix(19, 11, along), -4 + drift * 0.9, back),
			},
			mix(1.9, hasText ? 0.98 : 0.94, back),
		),
		app,
		spot.x,
		spot.y,
	);
	const sheets = appSheets(app, on, {
		shadow: scene.tone === "light" ? 0.34 : 0.6,
		opacity: come * (1 - out),
		focus: {
			x: (spot.x - 0.5) * APP_WIDTH,
			y: (spot.y - 0.5) * heightOf(app),
			sharp: mix(150, 900, back),
			softness: mix(0.05, 0, back),
		},
	});
	if (title) {
		const at = place({ x: 0, y: -350 - out * 300, z: 0 }, {});
		const words = wordsIn(title, at, now - turn - 0.05, {
			every: scene.beat / 4,
			text,
			accent,
		});
		for (const word of words) word.opacity = (word.opacity ?? 1) * (1 - out);
		sheets.push(...words);
	}
	return { backdrop: backdropOf(stage, scene.tone, now, 0.5, 0.35), sheets };
}

/** The most that a recording is enlarged. Beyond, its letters get soft. */
const MOST_ENLARGED = 2.6;

function step(scene: StepScene, now: number, props: Props, stage: Stage): View {
	const { app, piece, still, title } = props;
	const { back, text, accent } = inksOf(stage, scene.tone);
	if (!app || !piece) return { backdrop: backdropOf(stage, scene.tone, now), sheets: [] };
	const way = scene.side === "right" ? 1 : -1;
	const { box } = piece;
	const isPressed = scene.press !== undefined;
	const press = scene.press ?? scene.length;
	const out = leaving(scene, now);
	const come = settle(during(now, 0, 0.8));
	const pushed = isPressed ? push(now - press) : 0;
	const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	const size = { width: box.width * APP_WIDTH, height: box.height * heightOf(app) };
	const center = { x: (middle.x - 0.5) * APP_WIDTH, y: (middle.y - 0.5) * heightOf(app) };
	// How large the piece gets in the picture. Most of that is the camera being close.
	const wanted = Math.min(
		(title ? 820 : 1080) / size.width,
		600 / size.height,
		(MOST_ENLARGED * app.width) / APP_WIDTH,
	);
	const near = clamp(wanted / 1.35, 0.85, 3);
	// Afterwards it goes back a little, to show what the press did.
	const after = isPressed ? swing(during(now, press + 0.1, 0.9)) : 0;
	const turn = {
		x: mix(25, 16, after) - now * 0.9,
		y: -way * (mix(27, 18, after) - now * 1.6),
		z: way * mix(3.5, 1.5, after),
	};
	const zoom = mix(near, Math.max(1, near * 0.5), after);
	const on = aimed(
		place(
			{
				x: way * (title ? mix(400, 500, after) : 0) + way * mix(900, 0, come),
				y: mix(40, 0, after),
				z: -40 - pushed * 26 + now * 14 + out * 500,
			},
			turn,
			zoom,
		),
		app,
		mix(middle.x, 0.5, after * 0.55),
		mix(middle.y, 0.5, after * 0.75),
	);
	// The piece comes up on the first beat, and goes back after it was pressed.
	const down = isPressed ? swing(during(now, press + 0.08, 0.34)) : 0;
	const up = spring(now - scene.beat * 0.75) * (1 - down);
	const lifted = clamp(up);
	const sheets = appSheets(app, on, {
		shadow: scene.tone === "light" ? 0.34 : 0.6,
		opacity: clamp(come * 3) * (1 - out),
		light: mix(1, scene.tone === "light" ? 0.9 : 0.5, lifted),
		focus: { ...center, sharp: Math.max(size.width, 300) * 0.7, softness: 0.022 * lifted },
	});
	// It turns to the camera while it comes closer.
	const at = [0, 1, 2].map((row) => on[row] * center.x + on[4 + row] * center.y + on[12 + row]);
	const over = place(
		{ x: at[0], y: at[1] - 34 * up, z: at[2] + up * 210 - pushed * 120 },
		{ x: turn.x * (1 - 0.6 * up), y: turn.y * (1 - 0.6 * up), z: turn.z * (1 - 0.7 * up) },
		zoom * (1 + (wanted / near - 1) * 0.55 * up) * (1 - pushed * 0.05),
	);
	const radius = piece.radius * APP_WIDTH;
	const shows = (1 - out) * clamp(up * 6) * (1 - down ** 2);
	const sheet = { on: over, x: 0, y: 0, ...size, radius, opacity: shows };
	sheets.push(
		{ ...sheet, y: 30 / zoom, shadow: 60 / zoom, opacity: shows * 0.6 * lifted },
		{ ...sheet, picture: isPressed ? (still ?? app) : app, part: box, rim: 0.55 },
	);
	// A ring runs out from where it was pressed.
	const ring = isPressed ? during(now, press, 0.6) : 0;
	const wider = (settle(ring) * 120) / zoom;
	sheets.push({
		...sheet,
		width: size.width + wider * 2,
		height: size.height + wider * 2,
		radius: radius + wider,
		color: accent,
		line: mix(11, 2, ring) / zoom,
		opacity: ring > 0 && ring < 1 ? (1 - ring) * (1 - out) : 0,
	});
	if (title) {
		const left = -way * (stage.width / 2 - 120 - title.width / 2);
		const flat = place({ x: 0, y: 0 });
		// The app fades into the background behind the words.
		const room = { width: title.width + 300, height: FILM_HEIGHT * 2 };
		sheets.push({
			on: flat,
			x: left - way * mix(120, 60, after),
			y: 0,
			...room,
			color: back,
			shadow: 300,
			opacity: settle(during(now, 0, 0.4)) * 0.97,
		});
		const words = wordsIn(
			title,
			place({ x: left - way * out * 500, y: 0, z: now * 8 }, { y: way * 6 }),
			now - 0.12,
			{ every: scene.beat / 4, text, accent },
		);
		for (const word of words) word.opacity = (word.opacity ?? 1) * (1 - out);
		sheets.push(...words);
	}
	return { backdrop: backdropOf(stage, scene.tone, now, 0.5 + way * 0.2, 0.5), sheets };
}

function end(scene: EndScene, now: number, props: Props, stage: Stage): View {
	const { text, accent, isLight, back } = inksOf(stage, scene.tone);
	const { title, line, link, icon } = props;
	const sheets: Sheet[] = [];
	const on = place({ x: 0, y: -40, z: now * 10 }, { x: mix(3, 0, settle(during(now, 0, 2))) });
	const iconSize = 184;
	const gap = icon ? iconSize + 34 : 0;
	const all = gap + (title?.width ?? 0);
	const top = line || link ? -90 : 0;
	if (icon) {
		const come = spring(now, 2.2, 0.55);
		sheets.push({
			on: shifted(
				// It turns in place, like a door.
				multiply(
					shifted(on, -all / 2 + iconSize / 2, top),
					place({ x: 0, y: 0 }, { y: mix(-120, 0, clamp(come, 0, 1.2)) }),
				),
				0,
				0,
				mix(600, 0, clamp(come, 0, 1.1)),
			),
			x: 0,
			y: 0,
			width: iconSize,
			height: iconSize,
			picture: icon,
			opacity: clamp(now / 0.08),
		});
	}
	if (title)
		sheets.push(
			...wordsIn(title, shifted(on, all / 2 - title.width / 2, top), now - scene.beat / 2, {
				every: scene.beat / 2,
				text,
				accent,
			}),
		);
	if (line)
		sheets.push(
			...wordsIn(line, shifted(on, 0, top + 175), now - scene.beat * 2, {
				every: scene.beat / 4,
				text: blend(text, back, 0.3),
				accent,
			}),
		);
	if (link) {
		const since = now - scene.beat * 4;
		const come = spring(since, 2.1, 0.6);
		const at = shifted(on, 0, mix(420, top + 330, clamp(come, 0, 1.1)));
		const pill = { on: at, x: 0, y: 0, width: link.width + 96, height: 92, radius: 46 };
		const shows = clamp(since / 0.12);
		sheets.push(
			{ ...pill, y: 18, shadow: 40, opacity: 0.35 * shows },
			{ ...pill, color: isLight ? stage.colors.dark : WHITE, opacity: shows },
			...link.words.map(
				(word): Sheet => ({
					on: at,
					x: word.x,
					y: word.y,
					width: word.width,
					height: word.height,
					picture: word.picture,
					color: isLight ? WHITE : stage.colors.dark,
					opacity: shows,
				}),
			),
		);
	}
	return { backdrop: backdropOf(stage, scene.tone, now, 0.5, 0.45), sheets };
}

/** What a scene shows at a moment, in seconds from its start. */
export function viewOf(scene: PlannedScene, now: number, props: Props, stage: Stage): View {
	switch (scene.kind) {
		case "say":
			return say(scene, now, props, stage);
		case "reveal":
			return reveal(scene, now, props, stage);
		case "step":
			return step(scene, now, props, stage);
		case "end":
			return end(scene, now, props, stage);
	}
}

/** Where a scene's words go, and how large they can be. */
export function shapeOf(scene: PlannedScene, width: number) {
	const side = width - 260;
	switch (scene.kind) {
		case "say":
			return { width: side, height: FILM_HEIGHT - 300, size: 290, align: "center" } as const;
		case "reveal":
			return { width: side, height: 200, size: 150, align: "center" } as const;
		case "step":
			return { width: width * 0.35, height: 640, size: 156, align: "left" } as const;
		case "end":
			return { width: side - 300, height: 240, size: 216, align: "center" } as const;
	}
}
