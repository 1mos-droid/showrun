import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { vi } from "vitest";

/** A stand-in for a helper program: it says "ready" and answers each line. */
export function fakeHelperProcess(answer: (line: string) => string | null = () => "ok") {
	const child = Object.assign(new EventEmitter(), {
		stdin: new PassThrough(),
		stdout: new PassThrough(),
		stderr: new PassThrough(),
		kill: vi.fn(() => child.emit("exit", 0)),
		/** What it was sent. */
		lines: [] as string[],
	});
	let pending = "";
	child.stdin.on("data", (chunk: Buffer) => {
		pending += chunk.toString();
		let newline = pending.indexOf("\n");
		while (newline >= 0) {
			const line = pending.slice(0, newline);
			pending = pending.slice(newline + 1);
			child.lines.push(line);
			const reply = answer(line);
			if (reply !== null) child.stdout.write(`${reply}\r\n`);
			newline = pending.indexOf("\n");
		}
	});
	setImmediate(() => child.stdout.write("ready\r\n"));
	return child as typeof child & ChildProcessWithoutNullStreams;
}
