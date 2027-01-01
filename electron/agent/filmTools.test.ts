import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";
import { readFilmFile } from "../film/filmFile";
import { type FilmJob, type FilmService, registerFilmTools } from "./filmTools";

async function connect(changes: Partial<FilmService> = {}) {
	let job: FilmJob | null = null;
	const service = {
		openProject: vi.fn(async () => "/demos/open.showrun"),
		draft: vi.fn(async () => undefined),
		pictures: vi.fn(async () => ({ image: Buffer.from("png"), notes: ["It is small."] })),
		make: vi.fn(async (_film: string, file: string) => {
			job = { file, state: "making", progress: 0.42, notes: [] };
		}),
		status: () => job,
		settled: vi.fn(async () => job),
		stop: vi.fn(() => {
			if (job) job = { ...job, state: "stopped" };
		}),
		...changes,
	} satisfies FilmService;
	const server = new McpServer({ name: "test", version: "1" });
	registerFilmTools(server, service, 5);
	const client = new Client({ name: "test", version: "1" });
	const [one, other] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(one), client.connect(other)]);
	const call = async (name: string, given: Record<string, unknown> = {}) => {
		const { content, isError } = await client.callTool({ name, arguments: given });
		return { content: content as { type: string; text?: string; data?: string }[], isError };
	};
	return { service, client, call };
}

describe("film tools", () => {
	it("drafts a film of the open project, or of another one", async () => {
		const { service, call } = await connect();
		await call("draft_film", { film: "/demos/film.yaml" });
		expect(service.draft).toHaveBeenCalledWith("/demos/open.showrun", "/demos/film.yaml");
		await call("draft_film", { film: "/demos/film.yaml", project: "/demos/two.showrun" });
		expect(service.draft).toHaveBeenLastCalledWith("/demos/two.showrun", "/demos/film.yaml");
	});

	it("asks for a project when none is open", async () => {
		const { service, call } = await connect({ openProject: async () => null });
		const { isError, content } = await call("draft_film", { film: "/demos/film.yaml" });
		expect(isError).toBe(true);
		expect(content[0].text).toContain("No project is open");
		expect(service.draft).not.toHaveBeenCalled();
	});

	it("shows the scenes, and says what could look better", async () => {
		const { call } = await connect();
		const { content } = await call("film_pictures", { film: "/demos/film.yaml" });
		expect(content[0]).toMatchObject({ type: "image", mimeType: "image/png" });
		expect(Buffer.from(content[0].data ?? "", "base64").toString()).toBe("png");
		expect(content[1].text).toBe("- It is small.");
	});

	it("makes a film in the background, and can stop it", async () => {
		const { service, call } = await connect();
		const { content } = await call("make_film", {
			film: "/demos/film.yaml",
			file: "/demos/film.mp4",
		});
		expect(service.make).toHaveBeenCalledWith("/demos/film.yaml", "/demos/film.mp4", {
			size: "1080p",
			fps: "30",
		});
		expect(content[0].text).toContain("42%");
		expect((await call("film_status", { stop: true })).content[0].text).toContain("Stopped");
	});

	it.each([
		["film.yaml", "/demos/film.mp4", "whole path"],
		["/demos/film.yaml", "/demos/film.sh", "should end like"],
		["/demos/demo.showrun", "/demos/film.mp4", "should end like"],
	])("only writes films: %s, %s", async (film, file, problem) => {
		const { service, call } = await connect();
		const { isError, content } = await call("make_film", { film, file });
		expect(isError).toBe(true);
		expect(content[0].text).toContain(problem);
		expect(service.make).not.toHaveBeenCalled();
	});

	it("replaces a file only when it is told to", async () => {
		const { service, call } = await connect();
		const file = path.join(mkdtempSync(path.join(os.tmpdir(), "film-")), "film.mp4");
		writeFileSync(file, "an earlier film");
		const given = { film: "/demos/film.yaml", file };
		expect((await call("make_film", given)).content[0].text).toContain("Pass overwrite");
		expect(service.make).not.toHaveBeenCalled();
		await call("make_film", { ...given, overwrite: true });
		expect(service.make).toHaveBeenCalledOnce();
	});

	it("tells agents only about scenes that there are", async () => {
		const { client } = await connect();
		const { tools } = await client.listTools();
		const said = tools.find(({ name }) => name === "draft_film")?.description ?? "";
		const kinds = [...said.matchAll(/^- (\w+):/gm)].map(([, kind]) => kind);
		expect(kinds).toEqual(["say", "show", "click", "type", "end"]);
		for (const kind of kinds)
			expect(() =>
				readFilmFile(
					`demo: a.showrun\nscenes:\n  - ${kind}: start\n    beats: 4\n    tone: light`,
				),
			).not.toThrow();
	});
});
