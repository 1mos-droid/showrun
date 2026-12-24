import {
	GUIDE_MAKER,
	GUIDE_PICTURES,
	type GuideFiles,
	type GuidePicture,
} from "../../../shared/exportFolder";
import type { Words } from "../../../shared/stepWords";
import type { GuidePlan, GuideStep } from "./guidePlan";

// The guide as files: Markdown for a README or a wiki, and one web page that
// has its pictures inside, so that it can be sent as it is.

type Pictures = {
	/** By the step's id. */
	steps: ReadonlyMap<string, GuidePicture>;
	result?: GuidePicture;
};

const paragraphs = (text: string) => text.split(/\s*\n\s*/).filter((line) => line.trim() !== "");

/** Text as it is, whatever Markdown would make of it. */
export function escapeMarkdown(text: string): string {
	return (
		text
			.replace(/[\\`*[\]<>~|&]/g, "\\$&")
			// Inside of a word, it is only a letter.
			.replace(/(^|[^\p{L}\p{N}])_|_(?=[^\p{L}\p{N}]|$)/gu, (found) =>
				found.replace("_", "\\_"),
			)
			.replace(/^(\s*)([#+-])/, "$1\\$2")
			.replace(/^(\s*\d+)([.)])/, "$1\\$2")
	);
}

const escapeHtml = (text: string) =>
	text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");

const markdownPicture = (picture: GuidePicture, says: string) =>
	`![${escapeMarkdown(says)}](${GUIDE_PICTURES}/${picture.name})`;

function markdownStep(step: GuideStep, number: number, picture: GuidePicture | undefined): string {
	const mark = `${number}. `;
	const parts = [
		`**${escapeMarkdown(step.text)}**`,
		...paragraphs(step.note ?? "").map(escapeMarkdown),
		...(picture ? [markdownPicture(picture, step.text)] : []),
	];
	return mark + parts.join(`\n\n${" ".repeat(mark.length)}`);
}

function toMarkdown({ title, sections }: GuidePlan, { steps, result }: Pictures, t: Words) {
	const blocks = [`# ${escapeMarkdown(title)}`];
	for (const section of sections) {
		if (section.title) blocks.push(`## ${escapeMarkdown(section.title)}`);
		blocks.push(
			...section.steps.map((step, index) =>
				markdownStep(step, index + 1, steps.get(step.id)),
			),
		);
	}
	if (result)
		blocks.push(
			`## ${escapeMarkdown(t("guide.result", "The result"))}`,
			markdownPicture(result, t("guide.result", "The result")),
		);
	return `${blocks.join("\n\n")}\n`;
}

const STYLE = `
:root { color-scheme: light dark; --back: #fff; --text: #1b1d22; --soft: #5a5f69; --line: #d8dbe1; }
@media (prefers-color-scheme: dark) {
	:root { --back: #15171b; --text: #eceef2; --soft: #a4a9b4; --line: #34373f; }
}
*, ::before { box-sizing: border-box; }
body {
	margin: 0;
	background: var(--back);
	color: var(--text);
	font: 17px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif;
	overflow-wrap: anywhere;
}
main { max-width: 808px; margin: 0 auto; padding: 56px 24px 72px; }
h1 { margin: 0; font-size: clamp(28px, 6vw, 38px); line-height: 1.15; letter-spacing: -0.02em; text-wrap: balance; }
h2 { margin: 56px 0 0; font-size: 22px; line-height: 1.25; letter-spacing: -0.01em; text-wrap: balance; }
ol { margin: 28px 0 0; padding: 0; list-style: none; counter-reset: step; }
li { position: relative; min-height: 30px; padding-left: 46px; counter-increment: step; }
li + li { margin-top: 36px; }
li::before {
	content: counter(step);
	position: absolute;
	left: 0;
	top: 0;
	min-width: 28px;
	height: 28px;
	padding: 0 6px;
	border: 1px solid var(--line);
	border-radius: 14px;
	color: var(--soft);
	font-size: 14px;
	font-variant-numeric: tabular-nums;
	line-height: 26px;
	text-align: center;
}
p { margin: 6px 0 0; color: var(--soft); }
p.do { margin: 0; color: var(--text); font-weight: 600; }
img { display: block; width: 100%; height: auto; margin-top: 16px; border: 1px solid var(--line); border-radius: 10px; }
@media (max-width: 560px) {
	main { padding: 32px 16px 48px; }
	li img { width: calc(100% + 46px); margin-left: -46px; }
}
@media print {
	main { max-width: none; padding: 0; }
	li { break-inside: avoid; }
	h2 { break-after: avoid; }
}
`;

const htmlPicture = ({ data, width, height }: GuidePicture, says: string) =>
	`<img src="data:image/jpeg;base64,${data}" width="${width}" height="${height}" alt="${escapeHtml(says)}">`;

function htmlStep(step: GuideStep, picture: GuidePicture | undefined): string {
	return [
		"<li>",
		`<p class="do">${escapeHtml(step.text)}</p>`,
		...paragraphs(step.note ?? "").map((line) => `<p>${escapeHtml(line)}</p>`),
		...(picture ? [htmlPicture(picture, step.text)] : []),
		"</li>",
	].join("\n");
}

function toHtml(
	{ title, sections }: GuidePlan,
	{ steps, result }: Pictures,
	t: Words,
	language: string,
) {
	const body = [`<h1>${escapeHtml(title)}</h1>`];
	for (const section of sections)
		body.push(
			...(section.title ? [`<h2>${escapeHtml(section.title)}</h2>`] : []),
			// Safari only calls it a list with its role when it has other numbers.
			'<ol role="list">',
			...section.steps.map((step) => htmlStep(step, steps.get(step.id))),
			"</ol>",
		);
	if (result) {
		const says = t("guide.result", "The result");
		body.push(`<h2>${escapeHtml(says)}</h2>`, htmlPicture(result, says));
	}
	return `<!doctype html>
<html lang="${escapeHtml(language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${GUIDE_MAKER}
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body.join("\n")}
</main>
</body>
</html>
`;
}

export function writeGuide(
	plan: GuidePlan,
	pictures: Pictures,
	{ t, language }: { t: Words; language: string },
): GuideFiles {
	return {
		markdown: toMarkdown(plan, pictures, t),
		html: toHtml(plan, pictures, t, language),
		pictures: [
			...plan.sections.flatMap(({ steps }) =>
				steps.flatMap(({ id }) => pictures.steps.get(id) ?? []),
			),
			...(pictures.result ? [pictures.result] : []),
		],
	};
}
