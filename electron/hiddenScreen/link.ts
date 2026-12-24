import type { EditedSteps } from "../../src/shared/editedSteps";

// How the Showrun on the hidden screen and the one the person sees talk. Both
// are this program, and only the second one started the first.

/** A recording that was finished on the hidden screen. */
export type HiddenTake = {
	videoPath: string | null;
	/** The project that "Shoot again" made with it. */
	projectPath: string | null;
	/** What went wrong, if nothing was recorded. */
	problem?: string;
};

/** What the hidden Showrun asks for, with the answers. */
export type HiddenRequests = {
	/** Where its tools can be called. */
	ready: { ask: { url: string; token: string }; answer: null };
	openTake: { ask: HiddenTake; answer: null };
	/** The project that is open in front of the person. */
	openProject: { ask: null; answer: { path: string | null; isUnsaved: boolean } };
	editedSteps: { ask: null; answer: EditedSteps | null };
};

type Name = keyof HiddenRequests;
export type HiddenAnswers = {
	[N in Name]: (
		ask: HiddenRequests[N]["ask"],
	) => HiddenRequests[N]["answer"] | Promise<HiddenRequests[N]["answer"]>;
};

type Message =
	| { id: number; name: Name; ask: unknown }
	| { id: number; answer: unknown }
	| { id: number; problem: string };

/** One end of the connection: a started program, or this program itself. */
export type LinkPort = {
	send?(message: Message): unknown;
	on(event: "message", listener: (message: unknown) => void): unknown;
};

const ANSWER_TIMEOUT_MS = 20_000;

/** The side that asks. */
export function askThrough(port: LinkPort) {
	let last = 0;
	const waiting = new Map<number, (message: Message) => void>();
	port.on("message", (message) => {
		const { id } = message as Message;
		waiting.get(id)?.(message as Message);
		waiting.delete(id);
	});
	return <N extends Name>(
		name: N,
		ask: HiddenRequests[N]["ask"],
	): Promise<HiddenRequests[N]["answer"]> =>
		new Promise((resolve, reject) => {
			const id = ++last;
			const timer = setTimeout(() => {
				waiting.delete(id);
				reject(new Error("Showrun did not answer."));
			}, ANSWER_TIMEOUT_MS);
			waiting.set(id, (message) => {
				clearTimeout(timer);
				if ("problem" in message) reject(new Error(message.problem));
				else if ("answer" in message) resolve(message.answer as never);
			});
			port.send?.({ id, name, ask });
		});
}

/** The side that answers. */
export function answerThrough(port: LinkPort, answers: HiddenAnswers) {
	port.on("message", (message) => {
		const { id, name, ask } = message as { id: number; name: Name; ask: never };
		if (!(name in answers)) return;
		void Promise.resolve()
			.then(() => answers[name](ask))
			.then(
				(answer) => port.send?.({ id, answer }),
				(error) => port.send?.({ id, problem: String(error?.message ?? error) }),
			);
	});
}
