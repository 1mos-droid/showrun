import { describe, expect, it } from "vitest";
import { inEnglish } from "../../../shared/stepWords";
import type { GuidePlan } from "./guidePlan";
import { escapeMarkdown, writeGuide } from "./writeGuide";

const picture = (name: string) => ({ name, width: 1600, height: 1000, data: "/9j/4AAQ" });
const plan: GuidePlan = {
	title: "Website & more",
	sections: [
		{
			id: "one",
			title: "Create a <project>",
			steps: [
				{
					id: "a",
					text: "Click “New project”",
					note: "Opens the form.\n\n- Nothing is saved yet.",
					picture: { atMs: 1 },
				},
				{ id: "b", text: 'Type “*Website* "1"”' },
			],
		},
		{ id: "two", title: "Open it", steps: [{ id: "c", text: "Press Enter" }] },
	],
	result: { atMs: 2 },
};
const files = writeGuide(
	plan,
	{ steps: new Map([["a", picture("step-01.jpg")]]), result: picture("result.jpg") },
	{ t: inEnglish, language: "en" },
);

describe("writeGuide", () => {
	it("writes Markdown whose steps keep their notes and pictures", () => {
		expect(files.markdown).toBe(`# Website \\& more

## Create a \\<project\\>

1. **Click “New project”**

   Opens the form.

   \\- Nothing is saved yet.

   ![Click “New project”](images/step-01.jpg)

2. **Type “\\*Website\\* "1"”**

## Open it

1. **Press Enter**

## The result

![The result](images/result.jpg)
`);
	});

	it("writes one page with its pictures inside, and text stays text", () => {
		expect(files.html).toContain('<html lang="en">');
		expect(files.html).toContain("<title>Website &amp; more</title>");
		expect(files.html).toContain("<h2>Create a &lt;project&gt;</h2>");
		expect(files.html).toContain('<p class="do">Type “*Website* &quot;1&quot;”</p>');
		expect(files.html).toContain(
			'<img src="data:image/jpeg;base64,/9j/4AAQ" width="1600" height="1000" alt="Click “New project”">',
		);
		expect(files.html).not.toContain("images/");
		expect(files.html.match(/<li>/g)).toHaveLength(3);
	});

	it("lists its pictures in order", () => {
		expect(files.pictures.map(({ name }) => name)).toEqual(["step-01.jpg", "result.jpg"]);
	});
});

describe("escapeMarkdown", () => {
	it.each([
		["snake_case_name", "snake_case_name"],
		["_private_", "\\_private\\_"],
		["# 1", "\\# 1"],
		["12. May", "12\\. May"],
		["a <b> [c](d) `e`", "a \\<b\\> \\[c\\](d) \\`e\\`"],
		["&copy; C:\\x", "\\&copy; C:\\\\x"],
	])("keeps %s as it is", (text, escaped) => {
		expect(escapeMarkdown(text)).toBe(escaped);
	});
});
