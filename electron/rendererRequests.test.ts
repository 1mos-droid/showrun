import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { answerRendererRequest, askRenderer } from "./rendererRequests";

function openWindow() {
	const sent: { id: string; request: object }[] = [];
	const contents = Object.assign(new EventEmitter(), {
		send: (_channel: string, id: string, request: object) => sent.push({ id, request }),
	});
	return {
		sent,
		contents: contents as never as Parameters<typeof askRenderer>[0] & EventEmitter,
	};
}

describe("asking a window", () => {
	it("gets its answer, and only from that window", async () => {
		const { sent, contents } = openWindow();
		const answer = askRenderer(contents, { op: "status" });
		const [{ id, request }] = sent;
		expect(request).toEqual({ op: "status" });
		expect(answerRendererRequest(openWindow().contents, id, "wrong")).toBe(false);
		expect(answerRendererRequest(contents, "other", "wrong")).toBe(false);
		expect(answerRendererRequest(contents, id, { status: "idle" })).toBe(true);
		expect(await answer).toEqual({ status: "idle" });
		expect(answerRendererRequest(contents, id, "late")).toBe(false);
		expect(contents.listenerCount("destroyed")).toBe(0);
	});

	it("fails when the window can't do it, is closed or stays silent", async () => {
		const { sent, contents } = openWindow();
		const refused = askRenderer(contents, {});
		answerRendererRequest(contents, sent[0].id, { error: "Not recording" });
		await expect(refused).rejects.toThrow("Not recording");
		const closed = askRenderer(contents, {});
		contents.emit("destroyed");
		await expect(closed).rejects.toThrow("closed");
		await expect(askRenderer(contents, {}, 10)).rejects.toThrow("didn't answer");
	});
});
