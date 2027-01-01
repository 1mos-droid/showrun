import { describe, expect, it } from "vitest";
import { readFilmFile, USUAL_COLORS } from "./filmFile";

const film = (scenes: string, top = "demo: demo.showrun") =>
	readFilmFile(`${top}\nscenes:\n${scenes}`);

describe("film files", () => {
	it("reads each kind of scene", () => {
		const { scenes, music, tempo, colors } = film(`
  - say: Your demo *didn't*
  - show: Export
    text: Ready
    beats: 8
  - click: New project
    at: 40% 12%
  - type: Website
    tone: light
    in: other/two.showrun
  - end: showrun
    line: Demos you can shoot again
    link: example.com
    icon: icon.png
`);
		expect(scenes).toEqual([
			{ do: "say", text: "Your demo *didn't*" },
			{ do: "show", when: "Export", demo: "demo.showrun", text: "Ready", beats: 8 },
			{ do: "click", label: "New project", demo: "demo.showrun", at: { cx: 0.4, cy: 0.12 } },
			{ do: "type", typed: "Website", demo: "other/two.showrun", tone: "light" },
			{
				do: "end",
				name: "showrun",
				line: "Demos you can shoot again",
				link: "example.com",
				icon: "icon.png",
			},
		]);
		expect({ music, tempo, colors }).toEqual({ music: "on", tempo: 124, colors: USUAL_COLORS });
	});

	it("takes its own music, tempo and colours", () => {
		const read = film("  - say: Hi", "music: song.mp3\ntempo: 96\ncolors:\n  accent: '#0a7'");
		expect(read).toMatchObject({
			music: { file: "song.mp3" },
			tempo: 96,
			colors: { ...USUAL_COLORS, accent: "#0a7" },
		});
	});

	it("has calm music, with a tempo of its own", () => {
		expect(film("  - say: Hi", "music: calm")).toMatchObject({ music: "calm", tempo: 92 });
		expect(film("  - say: Hi", "music: calm\ntempo: 80").tempo).toBe(80);
	});

	it("says which of several it means", () => {
		expect(
			film("  - click: Choose\n    near: Ama Darko\n  - point at: Total\n    number: 2")
				.scenes,
		).toEqual([
			{ do: "click", label: "Choose", demo: "demo.showrun", near: "Ama Darko" },
			{ do: "point at", label: "Total", demo: "demo.showrun", number: 2 },
		]);
	});

	it.each([
		["- say: One\n    click: Two", 'Scene 1: "say", "click" are two scenes'],
		["- sing: La", 'Scene 1: Showrun doesn\'t know the scene "sing"'],
		["- say:", 'Scene 1: "say" needs a value'],
		["- say: Hi\n    beats: 100", 'Scene 1: "beats" is a whole number from 2 to 32'],
		["- say: Hi\n    tone: pink", 'Scene 1: "pink" isn\'t a tone'],
		["- say: Hi\n    text: no", 'Scene 1: Showrun doesn\'t know "text" here'],
		["- click: Save\n    in: ../secret.showrun", 'Scene 1: in: "../secret.showrun" is outside'],
		["- end: Me\n    icon: /etc/icon.png", 'Scene 1: icon: "/etc/icon.png" is outside'],
		[`- say: ${"long ".repeat(40)}`, 'Scene 1: "say" is too long'],
	])("says what is wrong with %s", (scene, problem) => {
		expect(() => film(`  ${scene}`)).toThrow(problem);
	});

	it.each([
		["colors:\n  accent: #2f6bff", "begins a comment"],
		["music: http://example.com/song.mp3", "outside"],
		["music: notes.txt", "a sound file"],
		["tempo: 20", "from 60 to 180"],
		["steps: []", 'doesn\'t know "steps"'],
	])("says what is wrong at the top: %s", (top, problem) => {
		expect(() => film("  - say: Hi", top)).toThrow(problem);
	});

	it("needs to know the demo", () => {
		expect(() => film("  - click: Save", "music: none")).toThrow("Which demo is this in?");
	});
});
