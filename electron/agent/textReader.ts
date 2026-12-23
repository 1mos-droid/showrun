import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";

// Reads text without Tesseract installed, using the copy that comes with
// Showrun: Tesseract compiled to WebAssembly and its English data. One screen
// takes about half a second, so it works on a thread of its own, which stays
// for a while because starting it costs almost as much again.

const nodeRequire = createRequire(import.meta.url);

const TIMEOUT_MS = 20_000;
const IDLE_MS = 60_000;

/** Runs on the thread. Plain JavaScript, so it needs no build output of its own. */
const THREAD = `
const fs = require("node:fs");
const zlib = require("node:zlib");
const { parentPort, workerData } = require("node:worker_threads");
const quiet = () => undefined;
async function start() {
	const tesseract = await require(workerData.engine)({ print: quiet, printErr: quiet });
	tesseract.FS.writeFile("/eng.traineddata", zlib.gunzipSync(fs.readFileSync(workerData.english)));
	const api = new tesseract.TessBaseAPI();
	if (api.Init("/", "eng", 1) !== 0) throw new Error("its English data did not load");
	// Sparse text: labels sit apart in app windows rather than in paragraphs.
	api.SetVariable("tessedit_pageseg_mode", "11");
	return { tesseract, api };
}
const ready = start();
ready.catch(quiet);
parentPort.on("message", async ({ id, image }) => {
	try {
		const { tesseract, api } = await ready;
		tesseract.FS.writeFile("/input", image);
		if (api.SetImageFile(1, 0) === 1) throw new Error("the picture could not be opened");
		api.Recognize(null);
		parentPort.postMessage({ id, tsv: api.GetTSVText(0) });
	} catch (error) {
		parentPort.postMessage({ id, error: String((error && error.message) || error) });
	}
});
`;

/** Tesseract's own command prints this first; the library leaves it out. */
const TSV_HEADER =
	"level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n";

/** Both files stay outside the app archive, where a thread can open them. */
function packagedFile(name: string): string {
	return nodeRequire.resolve(name).replace(/app\.asar(?=[\\/])/, "app.asar.unpacked");
}

export type TextReaderOptions = { timeoutMs?: number; idleMs?: number };

export type TextReader = {
	/** The picture's words as Tesseract's TSV, from a PNG or PGM file. */
	read(image: Buffer): Promise<string>;
	/** Stops the thread; the next picture starts a new one. */
	close(): void;
};

export function createTextReader({
	timeoutMs = TIMEOUT_MS,
	idleMs = IDLE_MS,
}: TextReaderOptions = {}): TextReader {
	type Job = { resolve(tsv: string): void; reject(error: Error): void };
	let thread: Worker | null = null;
	let idle: NodeJS.Timeout | undefined;
	let lastId = 0;
	const jobs = new Map<number, Job>();

	function stop(reason: string) {
		clearTimeout(idle);
		const current = thread;
		thread = null;
		for (const job of jobs.values()) job.reject(new Error(`Reading text failed: ${reason}`));
		jobs.clear();
		void current?.terminate();
	}

	function start(): Worker {
		const started = new Worker(THREAD, {
			eval: true,
			workerData: {
				engine: packagedFile("tesseract.js-core/tesseract-core-simd-lstm.js"),
				english: packagedFile("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"),
			},
		});
		// Nothing waits for this thread when the app quits.
		started.unref();
		started.on(
			"message",
			({ id, tsv, error }: { id: number; tsv?: string; error?: string }) => {
				const job = jobs.get(id);
				jobs.delete(id);
				if (error !== undefined) job?.reject(new Error(`Reading text failed: ${error}`));
				else job?.resolve(TSV_HEADER + (tsv ?? ""));
				if (jobs.size) return;
				clearTimeout(idle);
				idle = setTimeout(() => stop("it was idle"), idleMs);
				idle.unref();
			},
		);
		started.on("error", (error) => {
			if (thread === started) stop(error instanceof Error ? error.message : String(error));
		});
		started.on("exit", () => {
			if (thread === started) stop("its thread ended");
		});
		return started;
	}

	return {
		read(image) {
			clearTimeout(idle);
			return new Promise<string>((resolve, reject) => {
				const id = ++lastId;
				const timer = setTimeout(() => stop("it took too long"), timeoutMs);
				const done = () => clearTimeout(timer);
				jobs.set(id, {
					resolve: (tsv) => {
						done();
						resolve(tsv);
					},
					reject: (error) => {
						done();
						reject(error);
					},
				});
				try {
					thread ??= start();
					thread.postMessage({ id, image });
				} catch (error) {
					jobs.delete(id);
					done();
					reject(error instanceof Error ? error : new Error(String(error)));
				}
			});
		},
		close: () => stop("it was closed"),
	};
}
