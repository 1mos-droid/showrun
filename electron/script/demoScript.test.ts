import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type DemoScript, readDemoScript, type ScriptStep } from "./demoScript";
import { type Output, readOutput } from "./outputs";
import { ScriptError } from "./scriptValues";
import { writeDemoScript } from "./writeScript";

const steps = (text: string, record = "record: screen") =>
	readDemoScript(`${record}\nsteps:\n${text}`).steps.map(({ id: _, ...step }) => step);

const problem = (text: string) => {
	try {
		readDemoScript(text);
	} catch (error) {
		if (error instanceof ScriptError) return error.message;
		throw error;
	}
	return null;
};
const stepProblem = (text: string) => problem(`record: screen\nsteps:\n  - ${text}`);

describe("readDemoScript", () => {
	it("reads a script as someone would write it", () => {
		expect(
			readDemoScript(`
record: { window: My App, size: 960x640 }
look: demo.showrun
steps:
  - chapter: Create a project
  - click: New project
    note: Start here
  - type: Website
  - press: Enter
outputs: [demo.mp4, demo.gif, guide/, chapters/*.gif]
`),
		).toEqual({
			record: { kind: "window", title: "My App", size: { width: 960, height: 640 } },
			look: "demo.showrun",
			steps: [
				{ id: "script-1", action: "chapter", note: "Create a project" },
				{ id: "script-2", action: "click", label: "New project", note: "Start here" },
				{ id: "script-3", action: "type", text: "Website" },
				{ id: "script-4", action: "keys", keys: "Enter" },
			],
			outputs: [
				{ kind: "video", file: "demo.mp4", size: "1080p", fps: 30 },
				{ kind: "gif", file: "demo.gif", size: "medium", fps: 15, loop: true },
				{ kind: "guide", file: "guide" },
				{ kind: "chapters", file: "chapters", size: "medium", fps: 15, loop: true },
			],
		});
	});

	it("reads every kind of step", () => {
		expect(
			steps(`
  - double click: Budget
    near: March
  - right click:
    at: 40% 12.5%
  - point at: Help
  - drag: Card
    to: 60% 40%
  - scroll: down 3
    over: List
  - scroll: up
  - scroll: down 2 right 1
  - type private: mail password
  - wait: 1.5s
  - wait: 800ms
  - wait: 2
  - switch to: Terminal
    app: kitty
`),
		).toEqual([
			{ action: "click", label: "Budget", nearText: "March", count: 2 },
			{ action: "click", at: { cx: 0.4, cy: 0.125 }, button: "right" },
			{ action: "move", label: "Help" },
			{ action: "drag", label: "Card", to: { cx: 0.6, cy: 0.4 } },
			{ action: "scroll", dx: 0, dy: 3, label: "List" },
			{ action: "scroll", dx: 0, dy: -1 },
			{ action: "scroll", dx: 1, dy: 2 },
			{ action: "type", secret: true, private: "mail password" },
			{ action: "wait", durationMs: 1500 },
			{ action: "wait", durationMs: 800 },
			{ action: "wait", durationMs: 2000 },
			{ action: "focus_window", window: { title: "Terminal", app: "kitty" } },
		]);
	});

	it("reads the steps of a web page", () => {
		expect(
			steps(
				`
  - open: /pricing
  - click:
    element: "#buy"
  - choose: Blue
    element: "#color"
  - scroll: down 600
`,
				"record: { web: https://example.com/shop }",
			),
		).toEqual([
			{ action: "navigate", value: "/pricing" },
			{ action: "click", selector: "#buy" },
			{ action: "select", value: "Blue", selector: "#color" },
			{ action: "scroll", dx: 0, dy: 600 },
		]);
	});

	it("takes every text as it is written", () => {
		expect(
			steps("  - type: 007\n  - click: Yes\n  - type: 2026-01-01\n  - click: null"),
		).toEqual([
			{ action: "type", text: "007" },
			{ action: "click", label: "Yes" },
			{ action: "type", text: "2026-01-01" },
			{ action: "click", label: "null" },
		]);
	});

	it.each([
		["", 'A script needs "steps:"'],
		["steps: [{ click: Save }]", 'A script needs "record:"'],
		["record: screen\nsteps: []", 'A script needs "steps:"'],
		["record: screen\nsteps: [{ click: Save }]\nrun: rm", 'doesn\'t know "run"'],
		["record: screen\nsteps:\n  - click: 'Save", "Line "],
		["record: window\nsteps: [{ click: Save }]", 'record: "record" says what to record'],
		["record: { window: }\nsteps: [{ click: Save }]", 'record: "window" needs a value'],
		[
			"record: { web: 'file:///etc/passwd' }\nsteps: [{ click: Save }]",
			"address of a public https page",
		],
		["record: { window: A, screen: B }\nsteps: [{ click: Save }]", 'needs one of "window"'],
	])("says what is wrong with %j", (script, message) => {
		expect(problem(script)).toContain(message);
	});

	it.each([
		["klick: Save", 'Step 1: Showrun doesn\'t know the step "klick"'],
		["Save", "Step 1: A step says what to do"],
		["click:", 'Step 1: "click" needs the text on what it is about'],
		["{ click: Save, type: Hello }", 'Step 1: "click", "type" are two steps'],
		["{ click: Save, nota: Hello }", 'Step 1: Showrun doesn\'t know "nota" here'],
		["{ click: Save, at: middle }", '"middle" isn\'t a place'],
		["{ click: Save, at: 140% 20% }", "isn't a place"],
		["drag: Card", '"drag" needs an end'],
		["press: Hyper+X", 'Unknown modifier "Hyper"'],
		["wait: soon", '"soon" isn\'t a time'],
		["wait: 1000s", "The longest wait is 5 minutes"],
		["scroll: sideways 2", "isn't a way to scroll"],
		["scroll: down 600", "The most at once is 50"],
		["type private: $HOME", "isn't a name for a private text"],
		["click: [a, b]", '"click" has to be a text'],
	])("says what is wrong with the step %j", (step, message) => {
		expect(stepProblem(step)).toContain(message);
	});

	it.each([
		"../demo.mp4",
		"/tmp/demo.mp4",
		"a/../../b.gif",
		"C:/demo.mp4",
		"a\\b.mp4",
		"~/a.gif",
	])("writes nothing outside of its folder, like %s", (file) => {
		const script = `record: screen\nsteps: [{ click: Save }]\noutputs: ['${file}']`;
		expect(problem(script)).toContain("outside the script's folder");
	});

	it("only makes files that a video can become", () => {
		const script = (file: string) =>
			`record: screen\nsteps: [{ click: Save }]\noutputs: [${file}]`;
		expect(problem(script("start.sh"))).toContain('can\'t make "start.sh"');
		expect(problem(script("{ file: demo.mp4, loop: no }"))).toContain('"loop" doesn\'t fit');
		expect(problem(script("{ file: demo.gif, fps: 60 }"))).toContain("Choose 15, 20, 25, 30");
	});

	it("isn't stopped by a file that blows itself up", () => {
		const names = Array.from({ length: 40 }, (_, i) => i);
		const bomb = names
			.map((i) => `a${i}: &a${i} [${i ? `*a${i - 1}, *a${i - 1}` : "x"}]`)
			.join("\n");
		expect(problem(`${bomb}\nsteps: *a39\nrecord: screen`)).toContain("doesn't know");
		expect(problem(`# ${"x".repeat(300_000)}`)).toContain("too large");
	});
});

const text = fc
	.string({ unit: "binary", minLength: 1, maxLength: 12 })
	.filter((value) => value.isWellFormed?.() !== false);
const percent = fc.integer({ min: 0, max: 10_000 }).map((value) => value / 10_000);
const place = fc.record({ cx: percent, cy: percent });
const optional = <T>(arb: fc.Arbitrary<T>) => fc.option(arb, { nil: undefined });
const target = fc.oneof(
	fc.record({ label: text, nearText: optional(text) }),
	fc.record({ at: place, nearText: optional(text) }),
	fc.record({ selector: text, label: optional(text) }),
);
const step = fc.oneof(
	fc.record({ action: fc.constant("chapter"), note: text }),
	target.chain((on) =>
		fc.oneof(
			fc.constant({ action: "click", ...on }),
			fc.constant({ action: "click", ...on, count: 2 }),
			fc
				.constantFrom("right", "middle")
				.map((button) => ({ action: "click", ...on, button })),
			optional(text).map((note) => ({ action: "move", ...on, note })),
			place.map((to) => ({ action: "drag", ...on, to })),
		),
	),
	fc.record({ action: fc.constant("type"), text, note: optional(text) }),
	fc.record({
		action: fc.constant("keys"),
		keys: fc.constantFrom("Ctrl+Shift+T", "Enter", "+", "Ctrl++", "PageUp", "Alt+F4"),
	}),
	fc.record({
		action: fc.constant("wait"),
		durationMs: fc.integer({ min: 1, max: 3000 }).map((value) => value * 100),
	}),
	fc.record({
		action: fc.constant("scroll"),
		dx: fc.integer({ min: -50, max: 50 }),
		dy: fc.integer({ min: -50, max: 50 }),
	}),
	fc.record({
		action: fc.constant("focus_window"),
		window: fc.record({ title: text, app: text }),
	}),
) as fc.Arbitrary<Omit<ScriptStep, "id">>;
const output = fc.constantFrom<Output>(
	readOutput({ file: "a.mp4" }),
	readOutput({ file: "a b/c.mp4", size: "4k", fps: "60" }),
	readOutput({ file: "a.gif", loop: "no" }),
	readOutput({ file: "a/*.gif", size: "large" }),
	readOutput({ file: "guide/" }),
	readOutput({ file: "guide/", title: "It's: easy" }),
);

describe("writeDemoScript", () => {
	it("writes what someone would write by hand", () => {
		const script = `# Shoot it with: showrun shoot demo.yaml

record:
  window: Taskbook
  app: taskbook
  size: 960x640

look: demo.showrun

steps:
  - chapter: Create a project
  - click: New project
    note: 'Start here: it is quick'
  - type: "12"
  - press: Ctrl+Enter
  - wait: 1.5s

  - chapter: Find it
  - click:
    near: Budget
    at: 91.67% 40.1%
  - scroll: down 3
    over: List
  - type private: password

outputs:
  - demo.mp4
  - file: demo.gif
    size: large
  - guide/
`;
		const comment = "Shoot it with: showrun shoot demo.yaml";
		expect(writeDemoScript(readDemoScript(script), [comment])).toBe(
			script.replace('"12"', "'12'"),
		);
	});

	it("can always be read again", () => {
		fc.assert(
			fc.property(
				fc.array(step, { minLength: 1, maxLength: 6 }),
				optional(fc.array(output, { minLength: 1, maxLength: 3 })),
				(list, outputs) => {
					const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
					const script: DemoScript = plain({
						record: { kind: "screen", name: "" },
						look: "demo.showrun",
						steps: list.map((entry, index) => ({
							id: `script-${index + 1}`,
							...entry,
						})),
						...(outputs ? { outputs } : {}),
					});
					const again = readDemoScript(writeDemoScript(script));
					expect(plain(again)).toEqual(script);
				},
			),
			{ numRuns: 400 },
		);
	});
});

describe("phone scripts", () => {
	it("show a web page on a built-in phone, found by its id or its name, and tap", () => {
		const script = readDemoScript(
			"record:\n  web: https://example.com/shop\n  phone: Rounded, notch\nsteps:\n  - tap: Buy\n  - scroll: down 400",
		);
		expect(script.record).toEqual({
			kind: "web",
			url: "https://example.com/shop",
			device: "rounded-notch",
		});
		expect(script.steps.map(({ id: _, ...step }) => step)).toEqual([
			{ action: "click", label: "Buy" },
			{ action: "scroll", dx: 0, dy: 400 },
		]);
		const again = readDemoScript(writeDemoScript(script));
		expect(again.record).toEqual(script.record);
	});

	it("say which phones there are", () => {
		expect(
			problem("record: { web: recordly:demo, phone: iPhone 16 }\nsteps: [{ tap: Save }]"),
		).toContain('no phone called "iPhone 16"');
		expect(
			problem("record: { window: Notes, phone: rounded-notch }\nsteps: [{ tap: Save }]"),
		).toContain("phone");
	});
});
