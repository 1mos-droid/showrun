export async function withMediaDeadline<T>(
	work: (signal: AbortSignal) => Promise<T>,
	{ signal, timeoutMs, message }: { signal?: AbortSignal; timeoutMs: number; message: string },
): Promise<T> {
	signal?.throwIfAborted();
	const deadline = new AbortController();
	const attemptSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
	const timer = setTimeout(() => {
		deadline.abort(new DOMException(message, "TimeoutError"));
	}, timeoutMs);
	let onAbort: (() => void) | undefined;
	const interrupted = new Promise<never>((_, reject) => {
		onAbort = () => reject(attemptSignal.reason);
		attemptSignal.addEventListener("abort", onAbort, { once: true });
	});
	try {
		return await Promise.race([work(attemptSignal), interrupted]);
	} finally {
		clearTimeout(timer);
		if (onAbort) attemptSignal.removeEventListener("abort", onAbort);
	}
}

/** Fails once the work has not reported progress for the given time. */
export async function withIdleDeadline<T>(
	work: (progress: () => void) => Promise<T>,
	{ timeoutMs, message }: { timeoutMs: number; message: string },
): Promise<T> {
	let lastProgressMs = performance.now();
	let check: ReturnType<typeof setInterval> | undefined;
	const idle = new Promise<never>((_, reject) => {
		check = setInterval(() => {
			if (performance.now() - lastProgressMs >= timeoutMs)
				reject(new DOMException(message, "TimeoutError"));
		}, timeoutMs / 4);
	});
	try {
		return await Promise.race([
			work(() => {
				lastProgressMs = performance.now();
			}),
			idle,
		]);
	} finally {
		clearInterval(check);
	}
}
