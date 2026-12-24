import { afterEach, describe, expect, it, vi } from "vitest";
import {
	normalizeCloudEndpoint,
	parseCloudRecordingList,
	parseCloudShareTicket,
} from "../cloudShareContract";

const configured = "https://share.showrun.test/api/upload";
afterEach(() => vi.unstubAllEnvs());

describe("cloud share contract", () => {
	it("accepts only the server this build was made for and local development", () => {
		vi.stubEnv("VITE_CLOUD_SHARE_ENDPOINT", configured);
		expect(normalizeCloudEndpoint("https://share.showrun.test/api/upload#ignored")).toBe(
			"https://share.showrun.test/api/upload",
		);
		expect(normalizeCloudEndpoint("http://localhost:8787/api/upload")).toBe(
			"http://localhost:8787/api/upload",
		);
	});

	it("normalizes a Voom upload ticket and derives its metadata endpoint", () => {
		expect(
			parseCloudShareTicket({
				shareCode: "abc123",
				uploadURL: "http://localhost:8787/api/upload-data/abc123",
				shareURL: "http://localhost:8787/s/abc123",
			}),
		).toEqual({
			uploadUrl: "http://localhost:8787/api/upload-data/abc123",
			shareUrl: "http://localhost:8787/s/abc123",
			shareCode: "abc123",
			method: "PUT",
			headers: {},
			finalizeUrl: "http://localhost:8787/api/metadata/abc123",
		});
	});

	it("uploads nowhere when no server is set up", () => {
		vi.stubEnv("VITE_CLOUD_SHARE_ENDPOINT", "");
		expect(() => normalizeCloudEndpoint(configured)).toThrow(
			"only allowed through the Showrun service",
		);
		// Plain HTTP is for the local server only.
		vi.stubEnv("VITE_CLOUD_SHARE_ENDPOINT", "http://share.example.com/api/upload");
		expect(() => normalizeCloudEndpoint("http://share.example.com/api/upload")).toThrow(
			"only allowed through the Showrun service",
		);
	});

	it("rejects insecure and untrusted remote endpoints", () => {
		vi.stubEnv("VITE_CLOUD_SHARE_ENDPOINT", configured);
		expect(() => normalizeCloudEndpoint("https://recordly.dev/api/upload")).toThrow(
			"only allowed through the Showrun service",
		);
		expect(() => normalizeCloudEndpoint("https://untrusted.example.test/api/upload")).toThrow(
			"only allowed through the Showrun service",
		);
		expect(() =>
			normalizeCloudEndpoint("https://share.showrun.test.attacker.example/api/upload"),
		).toThrow("only allowed through the Showrun service");
		expect(() => normalizeCloudEndpoint("http://share.example.com/api/shares")).toThrow(
			"only allowed through the Showrun service",
		);
		expect(() => normalizeCloudEndpoint("https://share.example.com/api/upload")).toThrow(
			"only allowed through the Showrun service",
		);
		expect(() => normalizeCloudEndpoint("https://share.showrun.test/api/other")).toThrow(
			"endpoint is invalid",
		);
	});

	it("normalizes a presigned PUT ticket", () => {
		expect(
			parseCloudShareTicket({
				uploadUrl: "https://storage.example.com/upload",
				shareUrl: "https://share.example.com/s/123",
				headers: { "x-test": "value" },
			}),
		).toEqual({
			uploadUrl: "https://storage.example.com/upload",
			shareUrl: "https://share.example.com/s/123",
			shareCode: undefined,
			method: "PUT",
			headers: { "x-test": "value" },
			finalizeUrl: undefined,
		});
	});

	it("rejects unsupported methods and malformed headers", () => {
		expect(() =>
			parseCloudShareTicket({
				uploadUrl: "https://storage.example.com/upload",
				shareUrl: "https://share.example.com/s/123",
				method: "POST",
			}),
		).toThrow("presigned PUT");
		expect(() =>
			parseCloudShareTicket({
				uploadUrl: "https://storage.example.com/upload",
				shareUrl: "https://share.example.com/s/123",
				headers: { invalid: 42 },
			}),
		).toThrow("must be strings");
		expect(() =>
			parseCloudShareTicket({
				uploadUrl: "https://storage.example.com/upload",
				shareUrl: "https://share.example.com/s/123",
				headers: { authorization: "Bearer exfiltrate-me" },
			}),
		).toThrow("not allowed");
	});

	it("rejects an insecure remote upload URL", () => {
		expect(() =>
			parseCloudShareTicket({
				uploadUrl: "http://storage.example.com/upload",
				shareUrl: "https://share.example.com/s/123",
			}),
		).toThrow("uploadUrl must use HTTPS");
	});
});

describe("cloud recording library responses", () => {
	it.each([
		null,
		false,
		"invalid",
		[],
		{},
		{ videos: null },
	])("rejects malformed lists (%j)", (data) => {
		expect(() =>
			parseCloudRecordingList(data, "https://share.showrun.test/api/upload"),
		).toThrow("Invalid recordings response.");
	});
	it.each([
		null,
		false,
		"invalid",
		[],
		{},
		{ share_code: "abc", title: 1 },
	])("rejects malformed rows (%j)", (row) => {
		expect(() =>
			parseCloudRecordingList({ videos: [row] }, "https://share.showrun.test/api/upload"),
		).toThrow("Invalid recording response.");
	});
	it("uses the validated endpoint for links and normalizes readiness and size", () => {
		expect(
			parseCloudRecordingList(
				{
					videos: [
						{
							share_code: "abc123",
							title: "Fixture",
							file_size: 8,
							upload_completed: 1,
							created_at: "2026-01-01",
						},
					],
				},
				"https://share.showrun.test/api/upload",
			),
		).toEqual([
			{
				code: "abc123",
				title: "Fixture",
				size: 8,
				ready: true,
				createdAt: "2026-01-01",
				url: "https://share.showrun.test/s/abc123",
			},
		]);
	});
});
