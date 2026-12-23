import type { ChildProcessWithoutNullStreams } from "node:child_process";

// Windows and macOS are driven by a small long-running program, so an action
// costs a line on its stdin instead of a new process. It says "ready" once,
// then answers every line with "ok" or "err <reason>".

export type LineHelper = { send(line: string): Promise<void>; close(): void };

export type LineHelperOptions = {
	/** For messages, such as "Windows input helper". */
	name: string;
	spawn(): ChildProcessWithoutNullStreams;
	startTimeoutMs?: number;
	commandTimeoutMs?: number;
};

/** Starts the program and answers one command per line. */
export function startLineHelper({
	name,
	spawn,
	startTimeoutMs = 30_000,
	commandTimeoutMs = 10_000,
}: LineHelperOptions): LineHelper {
	const child = spawn();
	const waiting: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
	let buffer = "";
	let failed: Error | null = null;
	let ready: () => void = () => undefined;
	const started = new Promise<void>((resolve) => {
		ready = resolve;
	});
	const startTimer = setTimeout(
		() => fail(new Error(`The ${name} did not start`)),
		startTimeoutMs,
	);
	startTimer.unref?.();
	const fail = (error: Error) => {
		if (failed) return;
		failed = error;
		ready();
		for (const entry of waiting.splice(0)) entry.reject(error);
	};
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (chunk: string) => {
		buffer += chunk;
		let newline = buffer.indexOf("\n");
		while (newline >= 0) {
			const line = buffer.slice(0, newline).trim();
			buffer = buffer.slice(newline + 1);
			if (line === "ready") {
				clearTimeout(startTimer);
				ready();
			} else if (line === "ok") waiting.shift()?.resolve();
			else if (line.startsWith("err ")) waiting.shift()?.reject(new Error(line.slice(4)));
			newline = buffer.indexOf("\n");
		}
	});
	child.on("error", (error) => fail(new Error(`Could not start the ${name}: ${error.message}`)));
	// Writing to a helper that just exited throws EPIPE; treat it as stopped.
	child.stdin.on("error", () => fail(new Error(`The ${name} stopped`)));
	child.on("exit", () => {
		clearTimeout(startTimer);
		fail(new Error(`The ${name} stopped`));
	});
	return {
		async send(line) {
			await started;
			if (failed) throw failed;
			await new Promise<void>((resolve, reject) => {
				// A stuck helper would hold every later action, so give up on it and let
				// the next action start a new one. Long lines are text to type or a path
				// to follow, which take longer.
				const timer = setTimeout(
					() => {
						fail(new Error(`The ${name} stopped answering`));
						child.kill();
					},
					commandTimeoutMs + line.length * 20,
				);
				timer.unref?.();
				waiting.push({
					resolve: () => {
						clearTimeout(timer);
						resolve();
					},
					reject: (error) => {
						clearTimeout(timer);
						reject(error);
					},
				});
				child.stdin.write(`${line}\n`);
			});
		},
		close() {
			clearTimeout(startTimer);
			child.stdin.end();
			child.kill();
		},
	};
}

/** Starts the helper with the first line, and again after it died or was refused. */
export function keepLineHelper(
	start: () => LineHelper | Promise<LineHelper>,
	startAgainAfter: RegExp = /stopped|did not start|Could not start/,
): LineHelper {
	let helper: Promise<LineHelper> | null = null;
	const close = () => {
		void helper?.then((running) => running.close()).catch(() => undefined);
		helper = null;
	};
	return {
		async send(line) {
			helper ??= Promise.resolve().then(start);
			try {
				await (await helper).send(line);
			} catch (error) {
				if (startAgainAfter.test(String(error))) close();
				throw error;
			}
		},
		close,
	};
}
