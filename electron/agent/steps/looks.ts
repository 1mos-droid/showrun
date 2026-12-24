import { setImmediate } from "node:timers/promises";
import type { ScreenPoint } from "../../ipc/cursor/linuxWaylandPointer";
import type { TextBox } from "../screenText";
import { cut, inside } from "./strips";
import type { GrayPicture } from "./videoPictures";

// Recognises a button or an icon by how it looked in the last take. Only edges
// are compared, by how strong they are and which way they run. Both stay the
// same when a theme swaps light and dark. All pictures here have one pixel per
// desktop point.

type Size = { width: number; height: number };

/** Where a picture changes from pixel to pixel. */
export type Edges = Size & {
	strength: Int16Array;
	/** Which way each edge runs, as a vector of twice its angle: dark on light is light on dark. */
	flat: Int16Array;
	slant: Int16Array;
};

/** Part of a recording, and where it was in it. */
type Patch = { edges: Edges; box: TextBox };

export type Look = Patch & {
	/** The same with a bit around it. Three dots alone are too small to search a screen for. */
	wide: Patch;
};

export type Match = {
	/** 1 is exactly the same, 0 is nothing alike. */
	score: number;
	/** The same for its worst part, as wide as a letter: "Invoice 1" is not "Invoice 2". */
	weakest: number;
	/** The top left corner. */
	x: number;
	y: number;
};

/** For each new pixel along one side: the first old one it covers, and how much of each. */
function coverage(from: number, to: number) {
	const ratio = from / to;
	const taps = Math.ceil(ratio) + 1;
	const first = new Int32Array(to);
	const weights = new Float32Array(to * taps);
	for (let i = 0; i < to; i++) {
		const start = i * ratio;
		const end = Math.min(from, start + ratio);
		first[i] = Math.floor(start);
		for (let tap = 0; tap < taps; tap++) {
			const pixel = first[i] + tap;
			const covered = Math.min(end, pixel + 1) - Math.max(start, pixel);
			if (covered > 0) weights[i * taps + tap] = covered / (end - start);
		}
	}
	return { first, weights, taps };
}

/** The picture at another size, each new pixel the average of what it covers. */
export function resize(picture: GrayPicture, { width, height }: Size): GrayPicture {
	if (picture.width === width && picture.height === height) return picture;
	const across = coverage(picture.width, width);
	const rows = new Float32Array(width * picture.height);
	for (let y = 0, o = 0; y < picture.height; y++) {
		const row = y * picture.width;
		for (let x = 0; x < width; x++, o++) {
			let sum = 0;
			for (let tap = 0; tap < across.taps; tap++) {
				const weight = across.weights[x * across.taps + tap];
				if (weight) sum += weight * picture.luma[row + across.first[x] + tap];
			}
			rows[o] = sum;
		}
	}
	const down = coverage(picture.height, height);
	const luma = new Uint8Array(width * height);
	const line = new Float32Array(width);
	for (let y = 0; y < height; y++) {
		line.fill(0.5);
		for (let tap = 0; tap < down.taps; tap++) {
			const weight = down.weights[y * down.taps + tap];
			if (!weight) continue;
			const row = (down.first[y] + tap) * width;
			for (let x = 0; x < width; x++) line[x] += weight * rows[row + x];
		}
		luma.set(line, y * width);
	}
	return { luma, width, height };
}

/** Differences below this are noise from the video, or a soft shadow. */
const NOISE = 10;
/** A line is a line, however strong its colours are. */
const STRONGEST = 90;
/** Each edge also counts a little beside it, because letters may sit half a pixel further now. */
const SPREAD = [1, 2, 1, 2, 4, 2, 1, 2, 1];
const SPREAD_SUM = 16;

export function edgesOf({ luma, width, height }: GrayPicture): Edges {
	const strength = new Int16Array(width * height);
	const flat = new Int16Array(width * height);
	const slant = new Int16Array(width * height);
	const beside = SPREAD.map((_, i) => (Math.floor(i / 3) - 1) * width + (i % 3) - 1);
	for (let y = 1; y < height - 1; y++)
		for (let x = 1, i = y * width + 1; x < width - 1; x++, i++) {
			const across = luma[i + 1] - luma[i - 1];
			const down = luma[i + width] - luma[i - width];
			const squared = across * across + down * down;
			if (squared < 4 * NOISE * NOISE) continue;
			const strong = Math.min(Math.sqrt(squared) / 2, STRONGEST);
			const straight = (strong * (across * across - down * down)) / squared;
			const slanted = (strong * 2 * across * down) / squared;
			for (let k = 0; k < SPREAD.length; k++) {
				const j = i + beside[k];
				strength[j] += SPREAD[k] * strong;
				flat[j] += SPREAD[k] * straight;
				slant[j] += SPREAD[k] * slanted;
			}
		}
	return { strength, flat, slant, width, height };
}

function patchOf(edges: Edges, box: TextBox): Patch {
	const part = (values: Int16Array) => cut(values, edges.width, box);
	return {
		edges: {
			strength: part(edges.strength),
			flat: part(edges.flat),
			slant: part(edges.slant),
			width: box.width,
			height: box.height,
		},
		box,
	};
}

/** Around a point without a label, the smallest of these that shows something. */
const SIZES = [36, 56, 88, 140, 220];
/** How many pixels of edges are something. A flat place has nothing to recognise it by. */
const ENOUGH_EDGES = 60;
/** Text needs this much around it, or "Delete" would also fit "Deleted". */
const LABEL_MARGIN = 7;
/** With more, any icon would look like any other one with nothing around it. */
const ICON_MARGIN = 3;

/** The part of a box that shows something, or null when that isn't enough to go by. */
function detailsIn({ strength, width }: Edges, box: TextBox): TextBox | null {
	let count = 0;
	let [left, top, right, bottom] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, 0, 0];
	for (let y = box.y; y < box.y + box.height; y++)
		for (let x = box.x; x < box.x + box.width; x++) {
			if (strength[y * width + x] <= NOISE * SPREAD_SUM) continue;
			count++;
			left = Math.min(left, x);
			right = Math.max(right, x);
			top = Math.min(top, y);
			bottom = Math.max(bottom, y);
		}
	return count < ENOUGH_EDGES
		? null
		: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

const grow = (box: TextBox, by: number): TextBox => ({
	x: box.x - by,
	y: box.y - by,
	width: box.width + 2 * by,
	height: box.height + 2 * by,
});

/** What a step was on: its label if it had one, else the smallest part around it that stands out. */
export function lookOf(edges: Edges, at: ScreenPoint, label?: TextBox): Look | null {
	if (label) {
		const box = inside(edges, grow(label, LABEL_MARGIN));
		const patch = detailsIn(edges, box) && patchOf(edges, box);
		return patch && { ...patch, wide: patch };
	}
	for (const size of SIZES) {
		const square = { x: at.x - size / 2, y: at.y - size / 2, width: size, height: size };
		const box = inside(edges, square);
		const details = detailsIn(edges, box);
		if (!details) continue;
		const own = inside(edges, grow(details, ICON_MARGIN));
		return { ...patchOf(edges, own), wide: patchOf(edges, box) };
	}
	return null;
}

/** How alike the edges of a look and of a picture at this corner are, whatever their contrast. */
function likeness(edges: Edges, now: Edges, x: number, y: number): number {
	let own = 0;
	let other = 0;
	let both = 0;
	for (let row = 0, i = 0; row < edges.height; row++)
		for (let j = (y + row) * now.width + x, end = j + edges.width; j < end; i++, j++) {
			const flat = edges.flat[i];
			const slant = edges.slant[i];
			const flatNow = now.flat[j];
			const slantNow = now.slant[j];
			own += flat * flat + slant * slant;
			other += flatNow * flatNow + slantNow * slantNow;
			both += flat * flatNow + slant * slantNow;
		}
	return own && other ? Math.max(0, both / Math.sqrt(own * other)) : 0;
}

/** About a letter. */
const PART = 10;

/** How well the worst part of a look fits here. */
function weakestPart(edges: Edges, now: Edges, x: number, y: number): number {
	const down = Math.max(1, Math.round(edges.height / (2 * PART)));
	const across = Math.max(1, Math.round(edges.width / PART));
	const own = new Float64Array(down * across);
	const other = new Float64Array(down * across);
	const both = new Float64Array(down * across);
	for (let row = 0, i = 0; row < edges.height; row++) {
		const first = Math.floor((row * down) / edges.height) * across;
		const start = (y + row) * now.width + x;
		for (let column = 0; column < edges.width; column++, i++) {
			const part = first + Math.floor((column * across) / edges.width);
			const j = start + column;
			own[part] += edges.flat[i] ** 2 + edges.slant[i] ** 2;
			other[part] += now.flat[j] ** 2 + now.slant[j] ** 2;
			both[part] += edges.flat[i] * now.flat[j] + edges.slant[i] * now.slant[j];
		}
	}
	const most = Math.max(...own, ...other);
	let weakest = 1;
	for (let part = 0; part < own.length; part++) {
		const more = Math.max(own[part], other[part]);
		// Hardly anything to see there.
		if (more > most / 5) weakest = Math.min(weakest, both[part] / more);
	}
	return weakest;
}

/** How well a look fits here, or at most `reach` pixels further. */
export function matchAt(
	{ edges }: Patch,
	now: Edges,
	x: number,
	y: number,
	reach = { x: 4, y: 4 },
): Match {
	const best = { score: 0, x: Math.round(x), y: Math.round(y) };
	const { x: left, y: top } = best;
	const right = Math.min(now.width - edges.width, left + reach.x);
	const bottom = Math.min(now.height - edges.height, top + reach.y);
	for (let row = Math.max(0, top - reach.y); row <= bottom; row++)
		for (let column = Math.max(0, left - reach.x); column <= right; column++) {
			const score = likeness(edges, now, column, row);
			if (score > best.score) Object.assign(best, { score, x: column, y: row });
		}
	return { ...best, weakest: best.score ? weakestPart(edges, now, best.x, best.y) : 0 };
}

type Small = Size & { values: Float32Array };

/** Each new pixel is the average of `size` by `size` old ones, starting `x` and `y` further. */
function shrink({ strength, width, height }: Edges, size: number, x = 0, y = 0): Small {
	const wide = Math.max(0, Math.floor((width - x) / size));
	const high = Math.max(0, Math.floor((height - y) / size));
	const values = new Float32Array(wide * high);
	for (let row = 0, o = 0; row < high; row++)
		for (let column = 0; column < wide; column++, o++) {
			let sum = 0;
			for (let line = 0; line < size; line++) {
				const from = (y + row * size + line) * width + x + column * size;
				for (let i = from; i < from + size; i++) sum += strength[i];
			}
			values[o] = sum / (size * size);
		}
	return { values, width: wide, height: high };
}

type Place = { score: number; x: number; y: number };

/** Where a small shape fits better than right beside it. */
function peaks(shape: Small, map: Small, least: number): Place[] {
	const wide = map.width - shape.width + 1;
	const high = map.height - shape.height + 1;
	const size = shape.values.length;
	const sum = shape.values.reduce((all, value) => all + value, 0);
	// Compared without their average, so that a busy place doesn't fit everything.
	const own = shape.values.map((value) => value - sum / size);
	const spread = Math.sqrt(own.reduce((all, value) => all + value * value, 0));
	if (!spread || wide < 1 || high < 1) return [];
	const scores = new Float32Array(wide * high);
	for (let y = 0, at = 0; y < high; y++)
		for (let x = 0; x < wide; x++, at++) {
			let all = 0;
			let squares = 0;
			let both = 0;
			for (let row = 0, i = 0; row < shape.height; row++)
				for (let j = (y + row) * map.width + x, end = j + shape.width; j < end; i++, j++) {
					const value = map.values[j];
					all += value;
					squares += value * value;
					both += value * own[i];
				}
			const other = squares - (all * all) / size;
			scores[at] = other > 1 ? both / (spread * Math.sqrt(other)) : 0;
		}
	const found: Place[] = [];
	for (let y = 0, i = 0; y < high; y++)
		for (let x = 0; x < wide; x++, i++) {
			const score = scores[i];
			if (score < least) continue;
			const bottom = Math.min(high - 1, y + 1) * wide;
			const [left, right] = [Math.max(0, x - 1), Math.min(wide - 1, x + 1)];
			let isPeak = true;
			for (let row = Math.max(0, y - 1) * wide; isPeak && row <= bottom; row += wide)
				for (let j = row + left; j <= row + right; j++)
					if (scores[j] > score || (scores[j] === score && j < i)) isPeak = false;
			if (isPeak) found.push({ score, x, y });
		}
	return found;
}

/** Everything is first compared at this fraction of its size. */
const COARSE = 4;
/** How a look can lie on that grid. Between these it is a pixel off at most. */
const PHASES = [0, COARSE / 2];
/** How many places are then looked at closely, and how far around. */
const CANDIDATES = 60;
const CLOSE = { x: COARSE / 2 + 1, y: COARSE / 2 + 1 };

/** All places where a look appears at least this well, best first. */
export async function findLook(look: Look, now: Edges, least: number): Promise<Match[]> {
	const { edges, box, wide } = look;
	const map = shrink(now, COARSE);
	const candidates: Place[] = [];
	for (const down of PHASES)
		for (const right of PHASES) {
			const small = shrink(wide.edges, COARSE, right, down);
			for (const { score, x, y } of peaks(small, map, least / 2))
				candidates.push({
					score,
					x: x * COARSE - right + box.x - wide.box.x,
					y: y * COARSE - down + box.y - wide.box.y,
				});
			// The app also has a recording to look after.
			await setImmediate();
		}
	candidates.sort((a, b) => b.score - a.score);
	const close = (a: Place, b: Place, x: number, y: number) =>
		Math.abs(a.x - b.x) < x && Math.abs(a.y - b.y) < y;
	const checked: Place[] = [];
	const found: Match[] = [];
	for (const candidate of candidates) {
		if (checked.length === CANDIDATES) break;
		if (checked.some((other) => close(other, candidate, 2, 2))) continue;
		checked.push(candidate);
		const match = matchAt(look, now, candidate.x, candidate.y, CLOSE);
		if (match.score < least) continue;
		const known = found.findIndex((other) =>
			close(other, match, edges.width / 2, edges.height / 2),
		);
		if (known < 0) found.push(match);
		else if (found[known].score < match.score) found[known] = match;
	}
	return found.sort((a, b) => b.score - a.score);
}

/** A screen in little, to see whether it looks as it did. */
export type Overview = Size & { tiles: Float32Array };

const TILE = 16;
/** Tiles with less than this in them are empty. */
const EMPTY = 2 * SPREAD_SUM;

export const overviewOf = (edges: Edges): Overview => ({
	tiles: shrink(edges, TILE).values,
	width: edges.width,
	height: edges.height,
});

/** Which tiles look different in two pictures of the same size. */
function* compare(before: Overview, now: Overview): Generator<[tile: number, isSame: boolean]> {
	for (let i = 0; i < before.tiles.length; i++) {
		const less = Math.min(before.tiles[i], now.tiles[i]);
		const more = Math.max(before.tiles[i], now.tiles[i]);
		if (more >= EMPTY) yield [i, less >= more / 2];
	}
}

const sameSize = (a: Size, b: Size) => a.width === b.width && a.height === b.height;

/** The share of a screen that looks as it did, or null when it has another size. */
export function sameScreen(before: Overview, now: Overview): number | null {
	if (!sameSize(before, now)) return null;
	let same = 0;
	let all = 0;
	for (const [, isSame] of compare(before, now)) {
		all++;
		if (isSame) same++;
	}
	return all ? same / all : 1;
}

/** The parts of a screen that changed, by their number, or null when all of it has another size. */
export function changedTiles(before: Overview, now: Overview): number[] | null {
	if (!sameSize(before, now)) return null;
	return [...compare(before, now)].flatMap(([tile, isSame]) => (isSame ? [] : [tile]));
}

/** The share of these parts that looks as it did, or null when the screen has another size. */
export function sameTiles(tiles: readonly number[], before: Overview, now: Overview) {
	const changed = changedTiles(before, now);
	if (!changed) return null;
	const others = new Set(changed);
	const same = tiles.filter((tile) => !others.has(tile));
	return tiles.length ? same.length / tiles.length : 1;
}
