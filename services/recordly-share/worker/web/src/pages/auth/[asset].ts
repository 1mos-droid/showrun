import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { APIRoute } from "astro";

declare const __RECORDLY_PUBLIC_DIR__: string;

// Serve the desktop's original assets, so the web sign-in cannot drift.
const assets = {
	"showrun-banner-light.png": ["auth/showrun-banner-light.png", "image/png"],
	"showrun-banner-dark.png": ["auth/showrun-banner-dark.png", "image/png"],
	"google-logo.png": ["auth/google-logo.png", "image/png"],
	"microsoft-logo.svg": ["auth/microsoft-logo.svg", "image/svg+xml"],
	"showrun-demo.mp4": ["auth/showrun-demo.mp4", "video/mp4"],
	"showrun-demo.jpg": ["auth/showrun-demo.jpg", "image/jpeg"],
	"showrun-128.png": ["app-icons/showrun-128.png", "image/png"],
} as const;
export function getStaticPaths() {
	return Object.keys(assets).map((asset) => ({ params: { asset } }));
}
export const GET: APIRoute = async ({ params }) => {
	const asset = assets[params.asset as keyof typeof assets];
	if (!asset) return new Response(null, { status: 404 });
	const bytes = await readFile(join(__RECORDLY_PUBLIC_DIR__, asset[0]));
	return new Response(new Uint8Array(bytes), { headers: { "Content-Type": asset[1] } });
};
