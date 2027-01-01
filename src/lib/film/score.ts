import type { Cue, Part, Score } from "@/shared/film";

// The film's own music and sounds, made here note by note. It is nobody's
// recording, so a film with it can go anywhere. Its beats are where the cuts are.

export const SAMPLE_RATE = 48_000;
export type Sound = { left: Float32Array; right: Float32Array };

const TURN = Math.PI * 2;
const hertz = (note: number) => 440 * 2 ** ((note - 69) / 12);

/** The same noise every time, so the same film always sounds the same. */
function createNoise(seed: number) {
	let state = seed;
	return () => {
		state = (state * 1664525 + 1013904223) | 0;
		return state / 2 ** 31;
	};
}

const emptySound = (length: number): Sound => ({
	left: new Float32Array(length),
	right: new Float32Array(length),
});

/** Lets only what is near a pitch through, or only what is below or above it. */
function createFilter(kind: "low" | "high" | "band") {
	let [low, band] = [0, 0];
	return (value: number, frequency: number, narrow = 0.7) => {
		const speed = 2 * Math.sin((Math.PI * Math.min(frequency, SAMPLE_RATE / 7)) / SAMPLE_RATE);
		let high = 0;
		// Twice for each sample, which keeps it steady at high pitches.
		for (let pass = 0; pass < 2; pass++) {
			low += speed * 0.5 * band;
			high = value - low - band / narrow;
			band += speed * 0.5 * high;
		}
		return kind === "low" ? low : kind === "high" ? high : band;
	};
}

/** A saw without the harsh tones that a computer adds at high pitches. */
function saw(phase: number, step: number): number {
	let value = 2 * phase - 1;
	if (phase < step) {
		const near = phase / step;
		value -= near + near - near * near - 1;
	} else if (phase > 1 - step) {
		const near = (phase - 1) / step;
		value -= near * near + near + near + 1;
	}
	return value;
}

type Voice = {
	/** In samples. */
	start: number;
	length: number;
	gain: number;
	/** -1 is left, 1 is right. */
	side?: number;
};

function add(to: Sound, { start, length, gain, side = 0 }: Voice, play: (index: number) => number) {
	const [left, right] = [gain * Math.min(1, 1 - side), gain * Math.min(1, 1 + side)];
	const end = Math.min(to.left.length, Math.round(start + length));
	for (let at = Math.max(0, Math.round(start)), index = 0; at < end; at++, index++) {
		const value = play(index);
		to.left[at] += value * left;
		to.right[at] += value * right;
	}
}

const s = (seconds: number) => seconds * SAMPLE_RATE;
const fade = (index: number, seconds: number) => Math.exp(-index / s(seconds));
/** Soft first and last moments, so that nothing clicks. */
const edges = (index: number, length: number, seconds = 0.003) =>
	Math.min(1, index / s(seconds), (length - index) / s(0.008));

function kick(to: Sound, start: number, gain: number) {
	let phase = 0;
	add(to, { start, length: s(0.32), gain }, (index) => {
		const pitch = 47 + 130 * fade(index, 0.028) + 900 * fade(index, 0.0025);
		phase += pitch / SAMPLE_RATE;
		return (
			Math.tanh(Math.sin(phase * TURN) * 1.7) *
			fade(index, 0.13) *
			edges(index, s(0.32), 0.0005)
		);
	});
}

function clap(to: Sound, start: number, gain: number, seed: number) {
	const noise = createNoise(seed);
	const [band, high] = [createFilter("band"), createFilter("high")];
	add(to, { start, length: s(0.26), gain, side: 0.08 }, (index) => {
		const ms = (index / SAMPLE_RATE) * 1000;
		const bursts = [0, 10, 21].reduce(
			(sum, at) => sum + (ms >= at ? Math.exp(-(ms - at) / 5) : 0),
			0,
		);
		const tail = ms > 21 ? Math.exp(-(ms - 21) / 62) * 0.75 : 0;
		return high(band(noise(), 1700, 1.3), 620) * (bursts * 0.8 + tail) * 1.5;
	});
}

function hat(to: Sound, start: number, gain: number, open: boolean, seed: number, side: number) {
	const noise = createNoise(seed);
	const high = createFilter("high");
	const length = s(open ? 0.17 : 0.05);
	add(to, { start, length, gain, side }, (index) => {
		return (
			high(noise(), 6600) * fade(index, open ? 0.065 : 0.014) * edges(index, length, 0.0005)
		);
	});
}

/** A hand drum, for the beats between the beats. */
function drum(to: Sound, start: number, pitch: number, gain: number, side: number) {
	let phase = 0;
	add(to, { start, length: s(0.2), gain, side }, (index) => {
		phase += (pitch * (1 + 0.35 * fade(index, 0.012))) / SAMPLE_RATE;
		return Math.sin(phase * TURN) * fade(index, 0.055) * edges(index, s(0.2), 0.0008);
	});
}

function bass(to: Sound, start: number, note: number, seconds: number, gain: number) {
	const pitch = hertz(note) / SAMPLE_RATE;
	const low = createFilter("low");
	const length = s(seconds);
	let phase = 0;
	add(to, { start, length, gain }, (index) => {
		phase += pitch;
		const tone = saw(phase % 1, pitch) * 0.5 + Math.sin(phase * TURN) * 0.85;
		return (
			Math.tanh(low(tone, 190 + 950 * fade(index, 0.07), 1.1) * 1.5) * edges(index, length)
		);
	});
}

/** A struck string with a bright start, like a piano in a dance song. */
function piano(
	to: Sound,
	start: number,
	note: number,
	seconds: number,
	gain: number,
	side: number,
) {
	const pitch = hertz(note) / SAMPLE_RATE;
	const length = s(seconds + 0.12);
	let phase = 0;
	add(to, { start, length, gain, side }, (index) => {
		phase += pitch;
		const bite = 2.6 * fade(index, 0.05) + 0.55 * fade(index, 0.35);
		const tone =
			Math.sin(phase * TURN + bite * Math.sin(phase * TURN)) * 0.7 +
			Math.sin(phase * 2.002 * TURN + bite * 0.6 * Math.sin(phase * 3 * TURN)) * 0.3;
		const held = index < s(seconds) ? 1 : fade(index - s(seconds), 0.035);
		return tone * fade(index, 0.42) * held * edges(index, length, 0.001);
	});
}

/** Several saws a little apart, wide and bright. `open` goes from dull to bright. */
function chord(
	to: Sound,
	start: number,
	notes: readonly number[],
	{
		seconds,
		gain,
		open,
		swell = 0.004,
	}: { seconds: number; gain: number; open: number; swell?: number },
) {
	for (const [index, note] of notes.entries()) {
		for (const [voice, apart] of [-0.11, -0.05, 0.04, 0.12].entries()) {
			const pitch = hertz(note + apart) / SAMPLE_RATE;
			const low = createFilter("low");
			const length = s(seconds + 0.15);
			let phase = ((index * 7 + voice * 3) % 11) / 11;
			const side = (voice - 1.5) * 0.5;
			add(to, { start, length, gain: gain * 0.25, side }, (at) => {
				phase = (phase + pitch) % 1;
				const held = at < s(seconds) ? 1 : fade(at - s(seconds), 0.05);
				const cut = 260 + open * (1500 + 5200 * fade(at, 0.09));
				return low(saw(phase, pitch), cut, 0.9) * held * edges(at, length, swell);
			});
		}
	}
}

/** F, G, E minor, A minor: it climbs and never quite arrives, so it wants to go on. */
const CHORDS = [
	{ root: 41, notes: [57, 60, 64, 67] },
	{ root: 43, notes: [59, 62, 64, 67] },
	{ root: 40, notes: [55, 59, 62, 67] },
	{ root: 45, notes: [57, 60, 64, 71] },
	{ root: 41, notes: [57, 60, 65, 69] },
	{ root: 43, notes: [59, 62, 67, 71] },
	{ root: 48, notes: [60, 64, 67, 72] },
	{ root: 45, notes: [60, 64, 69, 72] },
] as const;

/** Sixteenths of two bars, and how hard each is played. */
const STABS = [1, 0, 0, 0.85, 0, 0, 0.95, 0, 0, 0, 0.8, 0, 0.7, 0, 0, 0.9].concat([
	0, 0, 0.85, 0, 0, 1, 0, 0, 0.8, 0, 0, 0.9, 0, 0, 0.95, 0,
]);
const BASS = [1, 0, 0, 0.7, 0, 0, 0.9, 0, 0.6, 0, 1, 0, 0, 0.8, 0, 0.6];
const DRUMS: [number, number, number, number][] = [
	// sixteenth, pitch, loudness, side
	[3, 392, 0.5, 0.45],
	[6, 294, 0.8, -0.35],
	[7, 294, 0.4, -0.35],
	[10, 392, 0.7, 0.45],
	[13, 294, 0.6, -0.35],
	[14, 220, 0.9, 0.1],
];
const MELODY = [72, 76, 79, 83, 79, 76, 84, 79];

/** Every second sixteenth comes a little late, as a hand would play it. */
const LATE = 0.13;

/** How much the kick pushes the rest down, for the pumping of dance music. */
function duck(sound: Sound, kicks: readonly number[], depth: number) {
	for (const start of kicks)
		for (let index = 0; index < s(0.26); index++) {
			const at = Math.round(start) + index;
			if (at >= sound.left.length) break;
			const share = index / s(0.26);
			const keeps = 1 - depth * (1 - share) ** 2;
			sound.left[at] *= keeps;
			sound.right[at] *= keeps;
		}
}

/** The echo of a large room. */
function inRoom(sound: Sound, seconds: number): Sound {
	const { length } = sound.left;
	const room = emptySound(length);
	for (const [side, [from, to]] of [
		[sound.left, room.left],
		[sound.right, room.right],
	].entries()) {
		for (const [index, delay] of [1557, 1617, 1491, 1422, 1277, 1356].entries()) {
			const size = Math.round(delay * 1.7) + side * 37 + index;
			const line = new Float32Array(size);
			const keep = 10 ** ((-3 * size) / SAMPLE_RATE / seconds);
			let dull = 0;
			for (let at = 0, spot = 0; at < length; at++, spot = (spot + 1) % size) {
				const back = line[spot];
				dull = back * 0.72 + dull * 0.28;
				line[spot] = from[at] + dull * keep;
				to[at] += back / 6;
			}
		}
		for (const size of [556 + side * 23, 441, 341 + side * 11]) {
			const line = new Float32Array(size);
			for (let at = 0, spot = 0; at < length; at++, spot = (spot + 1) % size) {
				const back = line[spot];
				line[spot] = to[at] + back * 0.5;
				to[at] = back - to[at] * 0.5;
			}
		}
	}
	return room;
}

/** Repeats it to the left and to the right. */
function echo(sound: Sound, seconds: number, keep: number) {
	const delay = Math.round(s(seconds));
	for (let at = delay; at < sound.left.length; at++) {
		sound.left[at] += sound.right[at - delay] * keep;
		sound.right[at] += sound.left[at - delay] * keep * 0.8;
	}
}

function mixIn(to: Sound, from: Sound, gain: number) {
	for (let at = 0; at < to.left.length; at++) {
		to.left[at] += from.left[at] * gain;
		to.right[at] += from.right[at] * gain;
	}
}

function playMusic(to: Sound, parts: readonly Part[], tempo: number) {
	const { length } = to.left;
	const beat = s(60 / tempo);
	const at16 = (index: number) => (index / 4) * beat + (index % 2 ? (beat / 4) * LATE : 0);
	const [beats, tones, lead, wet] = [0, 1, 2, 3].map(() => emptySound(length));
	const kicks: number[] = [];
	const firstFull = parts.find(({ energy }) => energy === "full")?.from ?? 0;
	for (const { from, to: until, energy } of parts) {
		const count = Math.round((until - from) * 4);
		const isFull = energy === "full";
		for (let index = 0; index < count; index++) {
			const sixteenth = from * 4 + index;
			const start = at16(sixteenth);
			// Each part begins with a strong beat, wherever the last one ended.
			const inBar = index % 16;
			const { root, notes } = CHORDS[Math.floor(index / 16) % CHORDS.length];
			const along = index / count;
			const isLast = count - index <= 4;
			// Every fourth bar makes room at its end, so the next one lands.
			const isTurn = isFull && Math.floor(index / 16) % 4 === 3 && inBar >= 8 && !isLast;
			const isLater = isFull && (index >= 64 || from > firstFull);
			if (energy === "close") continue;

			if (isFull && inBar % 4 === 0 && !(isTurn && inBar === 12)) {
				kicks.push(start);
				kick(beats, start, 0.95);
			}
			if (energy === "build" && inBar % 8 === 0) kick(beats, start, 0.5);
			if (isFull && inBar % 8 === 4) {
				clap(beats, start, 0.62, sixteenth + 5);
				clap(wet, start, 0.3, sixteenth + 5);
			}
			if (isTurn && inBar >= 10)
				drum(beats, start, 440 - (inBar - 10) * 45, 0.34, inBar % 2 ? 0.5 : -0.5);
			if (energy === "open" && inBar % 8 === 4) clap(wet, start, 0.35, sixteenth + 5);
			// A roll that gets louder leads into what comes next.
			if (energy === "build" && along > 0.45 && (along > 0.75 || index % 2 === 0))
				clap(beats, start, 0.12 + 0.34 * along, sixteenth);
			if (energy !== "open") {
				const loud = [0.5, 0.22, 0.34, 0.26][inBar % 4] * (isFull ? 1 : 0.7);
				hat(beats, start, loud * 0.85, false, sixteenth + 77, inBar % 2 ? 0.3 : -0.2);
				if (isFull && inBar % 4 === 2)
					hat(beats, start, isLater ? 0.62 : 0.5, true, sixteenth + 99, 0.15);
				for (const [when, pitch, loudness, side] of DRUMS)
					if (when === inBar && !(isLast && !isFull))
						drum(beats, start, pitch, loudness * (isFull ? 0.27 : 0.2), side);
			}
			const stab = STABS[index % 32];
			if (stab) {
				const open = isFull ? 1.35 : energy === "build" ? 0.3 + 0.8 * along : 0.2;
				const seconds = 0.13;
				chord(tones, start, notes, { seconds, gain: stab * (isFull ? 0.34 : 0.42), open });
				// Until the beat comes in, only the piano plays the rhythm.
				for (const [voice, note] of notes.entries())
					piano(
						tones,
						start,
						note + (voice % 2 ? 12 : 0),
						0.2,
						stab * (isFull ? 0.17 : 0.2),
						(voice - 1.5) * 0.35,
					);
				chord(wet, start, notes, { seconds: 0.09, gain: stab * 0.16, open: open * 0.7 });
			}
			const low = BASS[inBar];
			if (isFull && low)
				bass(tones, start, root + (inBar === 6 || inBar === 13 ? 12 : 0), 0.13, low * 0.42);
			if (isFull && index % 2 === 0) {
				const note = MELODY[(index / 2) % MELODY.length];
				const fits = notes.reduce<number>(
					(best, one) =>
						Math.abs(one + 12 - note) < Math.abs(best - note) ? one + 12 : best,
					notes[0] + 12,
				);
				piano(lead, start, fits + 12, 0.07, 0.11, inBar % 4 ? 0.4 : -0.4);
				// The second time around, another voice joins in above.
				if (isLater && inBar % 4 === 2) piano(lead, start, fits + 24, 0.09, 0.06, 0);
			}
		}
		if (energy === "close") {
			// The last chord lands on its own.
			const start = at16(from * 4);
			const seconds = ((until - from) * 60) / tempo;
			const home = [57, 60, 64, 67, 72];
			kick(beats, start, 1);
			bass(tones, start, 41, Math.min(1.1, seconds), 0.4);
			chord(tones, start, home, { seconds: Math.min(0.5, seconds), gain: 0.34, open: 1 });
			// It stays for as long as the name does.
			chord(tones, start, home, {
				seconds: seconds * 0.8,
				gain: 0.22,
				open: 0.32,
				swell: 0.02,
			});
			bass(tones, start, 45, seconds * 0.8, 0.2);
			chord(wet, start, home, { seconds: Math.min(0.5, seconds), gain: 0.5, open: 0.8 });
			for (const [index, note] of home.entries()) {
				piano(lead, start, note + 12, 1.4, 0.16, (index - 2) * 0.3);
				piano(lead, at16(from * 4 + 6 + index), note + 24, 0.5, 0.06, (index - 2) * 0.3);
			}
		}
	}
	duck(tones, kicks, 0.62);
	duck(lead, kicks, 0.4);
	echo(lead, (60 / tempo) * 0.75, 0.42);
	mixIn(wet, lead, 0.5);
	const room = inRoom(wet, 1.5);
	duck(room, kicks, 0.5);
	mixIn(to, beats, 0.8);
	mixIn(to, tones, 0.8);
	mixIn(to, lead, 0.9);
	mixIn(to, room, 0.55);
}

/** Three notes up and down in each half of a bar, as a hand would play them. */
const RIPPLE = [0, 1, 2, 3, 2, 1, 3, 2];
/** A slow tune above it. Two bars, in eighths; the others are rests. */
const TUNE: Record<number, number> = { 0: 3, 3: 2, 4: 1, 8: 2, 11: 3, 12: 1, 14: 0 };

/** Warm and unhurried: piano, strings and a soft beat. For films about people. */
function playCalm(to: Sound, parts: readonly Part[], tempo: number) {
	const { length } = to.left;
	const beat = s(60 / tempo);
	const at8 = (index: number) => (index / 2) * beat;
	const [beats, strings, keys, wet] = [0, 1, 2, 3].map(() => emptySound(length));
	for (const { from, to: until, energy } of parts) {
		const count = Math.round((until - from) * 2);
		const isFull = energy === "full";
		for (let index = 0; index < count; index++) {
			const start = at8(from * 2 + index);
			const inBar = index % 8;
			const { root, notes } = CHORDS[Math.floor(index / 8) % CHORDS.length];
			const along = index / count;
			if (energy === "close") continue;
			if (inBar === 0) {
				const seconds = ((Math.min(8, count - index) / 2) * beat) / SAMPLE_RATE;
				const open = isFull ? 0.34 : energy === "build" ? 0.16 + 0.14 * along : 0.1;
				chord(strings, start, notes, {
					seconds,
					gain: isFull ? 0.3 : 0.22,
					open,
					swell: 0.3,
				});
				if (energy !== "open")
					bass(strings, start, root, seconds * 0.9, isFull ? 0.24 : 0.14);
			}
			if (isFull && inBar === 5) bass(strings, start, root + 7, 0.5, 0.15);
			// The piano carries it from the first second.
			const loud = (inBar % 4 === 0 ? 0.3 : 0.2) * (energy === "open" ? 0.85 : 1);
			const side = (RIPPLE[inBar] - 1.5) * 0.3;
			piano(keys, start, notes[RIPPLE[inBar]] + (isFull ? 12 : 0), 0.5, loud, side);
			if (isFull) {
				piano(keys, start + beat / 4, notes[RIPPLE[(inBar + 3) % 8]], 0.3, 0.09, -side);
				const sung = TUNE[index % 16];
				if (sung !== undefined) piano(keys, start, notes[sung] + 24, 1.1, 0.17, 0.1);
				if (inBar === 0 || inBar === 5) kick(beats, start, inBar ? 0.34 : 0.5);
				if (inBar === 2 || inBar === 6) {
					drum(beats, start, 196, 0.2, 0.2);
					hat(beats, start, 0.3, true, index + 31, 0.2);
				}
			}
			if (energy !== "open") {
				const shake = (inBar % 2 ? 0.26 : 0.15) * (isFull ? 1 : along);
				hat(beats, start, shake, false, index + 7, inBar % 4 ? 0.35 : -0.35);
				hat(beats, start + beat / 4, shake * 0.5, false, index + 53, -0.3);
			}
		}
		if (energy === "close") {
			const start = at8(from * 2);
			const seconds = ((until - from) * 60) / tempo;
			const home = [55, 60, 64, 67, 72];
			chord(strings, start, home, {
				seconds: seconds * 0.85,
				gain: 0.3,
				open: 0.26,
				swell: 0.08,
			});
			bass(strings, start, 36, seconds * 0.8, 0.26);
			kick(beats, start, 0.45);
			for (const [index, note] of home.entries())
				piano(keys, start + (index * beat) / 6, note + 12, 1.8, 0.22, (index - 2) * 0.3);
			piano(keys, start + beat * 2, 88, 1.8, 0.12, 0.2);
		}
	}
	echo(keys, (60 / tempo) * 0.75, 0.22);
	mixIn(wet, keys, 0.55);
	mixIn(wet, strings, 0.4);
	mixIn(wet, beats, 0.12);
	mixIn(to, beats, 0.75);
	mixIn(to, strings, 0.7);
	mixIn(to, keys, 1);
	mixIn(to, inRoom(wet, 2.1), 0.6);
}

function playCue(to: Sound, { at, kind, length = 1 }: Cue) {
	const start = s(at);
	const noise = createNoise(Math.round(start) + 3);
	switch (kind) {
		case "click": {
			// The button goes down, and comes back up.
			for (const [later, pitch, gain] of [
				[0, 2300, 0.5],
				[0.07, 3100, 0.26],
			]) {
				const band = createFilter("band");
				add(to, { start: start + s(later), length: s(0.035), gain }, (index) => {
					const body = Math.sin((index / SAMPLE_RATE) * 190 * TURN) * fade(index, 0.008);
					return band(noise(), pitch, 2) * fade(index, 0.0035) * 2.2 + body * 0.9;
				});
			}
			return;
		}
		case "key": {
			const band = createFilter("band");
			add(to, { start, length: s(0.03), gain: 0.2 }, (index) => {
				return band(noise(), 1500, 1.5) * fade(index, 0.005) * 2;
			});
			return;
		}
		case "whoosh": {
			const seconds = 0.5;
			const band = createFilter("band");
			// It is loudest at the cut.
			add(to, { start: start - s(0.32), length: s(seconds), gain: 0.34 }, (index) => {
				const share = index / s(seconds);
				const loud = share < 0.64 ? (share / 0.64) ** 2.4 : ((1 - share) / 0.36) ** 2;
				return band(noise(), 400 + 3600 * Math.sin(share * Math.PI) ** 2, 1.1) * loud;
			});
			return;
		}
		case "impact": {
			let phase = 0;
			const low = createFilter("low");
			add(to, { start, length: s(1.1), gain: 0.55 }, (index) => {
				phase += (38 + 62 * fade(index, 0.09)) / SAMPLE_RATE;
				const boom = Math.sin(phase * TURN) * fade(index, 0.33);
				return boom + low(noise(), 1900, 0.7) * fade(index, 0.11) * 0.55;
			});
			return;
		}
		case "rise": {
			const band = createFilter("band");
			add(to, { start: start - s(length), length: s(length), gain: 0.2 }, (index) => {
				const share = index / s(length);
				return (
					band(noise(), 500 + 7000 * share ** 2, 1.6) *
					share ** 2.2 *
					edges(index, s(length))
				);
			});
		}
	}
}

/** Loud enough for a phone, and never distorted. */
function finish(sound: Sound, target: number) {
	const { length } = sound.left;
	// Only what is loud counts, so a quiet start doesn't make the rest too loud.
	const block = Math.round(s(0.4));
	const powers: number[] = [];
	for (let from = 0; from + block <= length; from += block) {
		let sum = 0;
		for (let at = from; at < from + block; at++)
			sum += sound.left[at] ** 2 + sound.right[at] ** 2;
		powers.push(sum / block / 2);
	}
	powers.sort((one, other) => other - one);
	const loud = powers.slice(0, Math.max(1, Math.ceil(powers.length * 0.6)));
	const level = Math.sqrt(loud.reduce((sum, power) => sum + power, 0) / loud.length);
	const gain = level > 1e-5 ? target / level : 1;
	for (const side of [sound.left, sound.right])
		for (let at = 0; at < length; at++) {
			const value = side[at] * gain;
			// Bends the highest peaks instead of cutting them.
			side[at] =
				Math.abs(value) < 0.6
					? value
					: Math.sign(value) * (0.6 + 0.35 * Math.tanh((Math.abs(value) - 0.6) / 0.35));
		}
}

export function playScore({ seconds, tempo, parts, cues, music }: Score): Sound {
	const sound = emptySound(Math.ceil(s(seconds)));
	if (music) {
		(music === "calm" ? playCalm : playMusic)(sound, parts, tempo);
		finish(sound, music === "calm" ? 0.16 : 0.19);
	}
	const [presses, swooshes] = [0, 1].map(() => emptySound(sound.left.length));
	for (const cue of cues)
		playCue(cue.kind === "click" || cue.kind === "key" ? presses : swooshes, cue);
	mixIn(sound, presses, 0.55);
	mixIn(sound, swooshes, music === "calm" ? 0.24 : 0.55);
	const { length } = sound.left;
	for (const side of [sound.left, sound.right])
		for (let at = 0; at < length; at++) {
			const ending = Math.min(1, (length - at) / s(0.25));
			side[at] = Math.max(-0.9, Math.min(0.9, side[at] * ending * 0.89));
		}
	return sound;
}

/** The sound as a WAV file with 16 bits. */
export function writeWav({ left, right }: Sound): Uint8Array {
	const bytes = new Uint8Array(44 + left.length * 4);
	const view = new DataView(bytes.buffer);
	const write = (at: number, text: string) => bytes.set(new TextEncoder().encode(text), at);
	write(0, "RIFF");
	view.setUint32(4, 36 + left.length * 4, true);
	write(8, "WAVEfmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 2, true);
	view.setUint32(24, SAMPLE_RATE, true);
	view.setUint32(28, SAMPLE_RATE * 4, true);
	view.setUint16(32, 4, true);
	view.setUint16(34, 16, true);
	write(36, "data");
	view.setUint32(40, left.length * 4, true);
	for (let at = 0; at < left.length; at++) {
		view.setInt16(44 + at * 4, Math.round(left[at] * 32767), true);
		view.setInt16(46 + at * 4, Math.round(right[at] * 32767), true);
	}
	return bytes;
}
