import { describe, expect, it } from "vitest";
import { createTerminal } from "./terminal";

function record(isTTY: boolean) {
	const written: string[] = [];
	const terminal = createTerminal({
		isTTY,
		columns: 30,
		write: (text: string) => written.push(text),
	});
	return { terminal, written };
}

describe("createTerminal", () => {
	it("gives a log a line for each step, and for each quarter of a long one", () => {
		const { terminal, written } = record(false);
		terminal.progress("Rendering demo.mp4", 0);
		terminal.progress("Rendering demo.mp4", 0.2);
		terminal.progress("Rendering demo.mp4", 0.5);
		terminal.progress("Rendering demo.mp4", 0.6);
		terminal.progress("Rendering demo.mp4", 1);
		terminal.say("Made demo.mp4");
		terminal.progress("Rendering demo.gif", 0.1);
		expect(written).toEqual([
			"Rendering demo.mp4\n",
			"Rendering demo.mp4 50%\n",
			"Made demo.mp4\n",
			"Rendering demo.gif\n",
		]);
	});

	it("keeps the progress in one line of a terminal", () => {
		const { terminal, written } = record(true);
		terminal.progress("Rendering demo.mp4", 0.101);
		terminal.progress("Rendering demo.mp4", 0.102);
		terminal.progress("Rendering demo.mp4", 0.2);
		terminal.say("Made demo.mp4");
		expect(written).toEqual([
			"Rendering demo.mp4 10%",
			"\r\u001b[K",
			"Rendering demo.mp4 20%",
			"\r\u001b[K",
			"Made demo.mp4\n",
		]);
	});

	it("cuts a line that would wrap, because only one line can be replaced", () => {
		const { terminal, written } = record(true);
		terminal.progress("x".repeat(100));
		expect(written).toEqual(["x".repeat(29)]);
	});
});
