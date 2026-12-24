import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";

// Asks a window something from the main process, through the same listener that
// answers agents there.

type Sender = Pick<WebContents, "send" | "once" | "removeListener">;

const waiting = new Map<string, { sender: Sender; answer(result: unknown): void }>();

export function askRenderer<T>(sender: Sender, request: object, timeoutMs = 10_000): Promise<T> {
	const id = randomUUID();
	return new Promise<T>((resolve, reject) => {
		const end = () => {
			clearTimeout(timer);
			waiting.delete(id);
			sender.removeListener("destroyed", gone);
		};
		const gone = () => {
			end();
			reject(new Error("The window was closed."));
		};
		const timer = setTimeout(() => {
			end();
			reject(new Error("The window didn't answer."));
		}, timeoutMs);
		waiting.set(id, {
			sender,
			answer(result) {
				end();
				const { error } = (result ?? {}) as { error?: unknown };
				if (typeof error === "string") reject(new Error(error));
				else resolve(result as T);
			},
		});
		sender.once("destroyed", gone);
		sender.send("agent-request", id, request);
	});
}

/** Takes an answer from a window. False when nobody here asked. */
export function answerRendererRequest(sender: Sender, id: unknown, result: unknown): boolean {
	const question = typeof id === "string" ? waiting.get(id) : undefined;
	if (!question || question.sender !== sender) return false;
	question.answer(result);
	return true;
}
