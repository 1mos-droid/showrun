// What a command prints. On a terminal its progress stays in one line. In a
// log every new step gets a line, and long ones another for every quarter.

export type Terminal = {
	say(text: string): void;
	/** What it is doing now, and how far it is, from 0 to 1. */
	progress(text: string, share?: number): void;
};

type Stream = { isTTY?: boolean; columns?: number; write(text: string): unknown };

export function createTerminal(stream: Stream = process.stdout): Terminal {
	let now = "";
	const clear = () => {
		if (stream.isTTY && now) stream.write("\r\u001b[K");
		now = "";
	};
	return {
		say(text) {
			clear();
			stream.write(`${text}\n`);
		},
		progress(text, share) {
			if (stream.isTTY) {
				const percent = share === undefined ? "" : ` ${Math.round(share * 100)}%`;
				const line = `${text}${percent}`.slice(0, Math.max(20, (stream.columns ?? 80) - 1));
				if (line === now) return;
				clear();
				stream.write(line);
				now = line;
			} else {
				const quarter = Math.floor((share ?? 0) * 4);
				const line = quarter > 0 && quarter < 4 ? `${text} ${quarter * 25}%` : text;
				if (line === now || (quarter === 4 && now)) return;
				stream.write(`${line}\n`);
				now = line;
			}
		},
	};
}
