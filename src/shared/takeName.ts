/** "Demo", "Demo (take 2)" and "Demo (take 3)" are takes of the same demo. */
export function splitTakeName(name: string): { demo: string; take: number } {
	const [, demo, take] = /^(.*\S) \(take (\d{1,4})\)$/.exec(name) ?? [];
	return demo ? { demo, take: Number(take) } : { demo: name, take: 1 };
}
