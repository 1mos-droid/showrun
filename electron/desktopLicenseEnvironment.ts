import { PAID_PLANS } from "../src/shared/paidPlans";

/**
 * The server that issues desktop licences: the one this build was made for, and only while
 * paid plans are on. Account tokens never go anywhere else.
 */
export function productionDesktopOrigin(): string | null {
	if (!PAID_PLANS) return null;
	const endpoint = URL.parse(import.meta.env.VITE_CLOUD_SHARE_ENDPOINT);
	const accounts = URL.parse(import.meta.env.VITE_SUPABASE_URL);
	return endpoint?.protocol === "https:" &&
		endpoint.pathname === "/api/upload" &&
		accounts?.protocol === "https:"
		? endpoint.origin
		: null;
}
