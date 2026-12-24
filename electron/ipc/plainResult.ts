// Electron puts its own words around an error that a handler throws, like
// "Error invoking remote method 'x': Error: …". People read some of these, so
// they go over as they are, and are thrown again on the other side.

export type PlainResult<T> = { value: T; error?: undefined } | { error: string };

/** For the main process: what the work gives, or what went wrong. */
export async function plainResult<T>(work: () => T | Promise<T>): Promise<PlainResult<T>> {
	try {
		return { value: await work() };
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}

/** For the other side. */
export async function unwrapResult<T>(result: Promise<PlainResult<T>>): Promise<T> {
	const settled = await result;
	if (settled.error !== undefined) throw new Error(settled.error);
	return settled.value;
}
