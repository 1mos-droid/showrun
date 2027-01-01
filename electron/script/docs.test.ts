import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readFilmFile } from "../film/filmFile";
import { readDemoScript } from "./demoScript";

const page = fs.readFileSync(path.join(__dirname, "../../docs/demo-scripts.md"), "utf8");
const examples = [...page.matchAll(/```yaml\n([\s\S]*?)```/g)].map(([, yaml]) => yaml);
/** What the first column of a table says, one row at a time. */
const rows = (title: string) =>
	page
		.split(`### \`${title}\``)[1]
		.split("\n##")[0]
		.split("\n")
		.filter((line) => line.startsWith("| `"))
		.map((line) => [...line.split("|")[1].matchAll(/`([^`]+)`/g)].map(([, words]) => words));

describe("the page about demo scripts", () => {
	it("shows a script that can be read", () => {
		const { steps, outputs } = readDemoScript(examples[0]);
		expect(steps).toHaveLength(4);
		expect(outputs?.map(({ kind }) => kind)).toEqual(["video", "chapters", "guide"]);
	});

	it("names only what a script can say", () => {
		const read = (record: string, step: string, output = "demo.mp4") =>
			readDemoScript(`record: ${record}\nsteps:\n  - ${step}\noutputs:\n  - ${output}\n`);
		const [records, steps, outputs] = ["record", "steps", "outputs"].map(rows);
		expect(records.length + steps.length + outputs.length).toBe(18);
		for (const [record] of records) read(`\n  ${record}`, "click: Save");
		for (const lines of steps) read("screen", lines.join("\n    "));
		for (const [file] of outputs) read("screen", "click: Save", file);
		read("\n  window: A\n  app: a\n  size: 960x640", "click: Save\n    near: Budget");
		read("\n  screen: DP-1\n  area: 1280x720 at 100,80", "scroll: down 5\n    over: Projects");
		read("\n  web: https://example.com", 'choose: Blue\n    element: "#color"');
		read("\n  web: https://example.com", "open: /pricing");
		read("\n  web: https://example.com\n  phone: rounded-notch", "tap: Save");
		const phone = examples.find((yaml) => yaml.includes("phone:"));
		expect(readDemoScript(phone ?? "").record).toMatchObject({ device: "rounded-notch" });
	});
});

describe("the page about launch films", () => {
	const film = fs.readFileSync(path.join(__dirname, "../../docs/launch-films.md"), "utf8");
	const [example] = [...film.matchAll(/```yaml\n([\s\S]*?)```/g)].map(([, yaml]) => yaml);
	const optionsAfter = (title: string) =>
		film
			.split(title)[1]
			.split("\n\n")
			.find((part) => part.startsWith("| "))
			?.split("\n")
			.flatMap((line) => /^\| `([^`]+)`/.exec(line)?.[1] ?? []) ?? [];

	it("shows a film that can be read", () => {
		expect(readFilmFile(example).scenes).toHaveLength(7);
	});

	it("names only what a film can say", () => {
		const scenes = optionsAfter("### Scenes");
		const options = optionsAfter("Each scene can also say:");
		const top = optionsAfter("### At the top");
		expect([scenes.length, options.length, top.length]).toEqual([6, 6, 4]);
		for (const scene of scenes) readFilmFile(`demo: a.showrun\nscenes:\n  - ${scene}`);
		for (const option of options)
			readFilmFile(`demo: a.showrun\nscenes:\n  - click: Save\n    ${option}`);
		for (const option of top)
			readFilmFile(`${option.replace("colors:", "colors: {}")}\nscenes:\n  - say: Hi`);
	});
});
