import { CLOUD_SHARE_ENDPOINT } from "@/components/video-editor/cloud/endpoint";

/**
 * The online services this build was set up with (see .env.example). Showrun works fully
 * without any, so a screen that needs one hides itself instead of leading to a dead end.
 */
export const ACCOUNTS_AVAILABLE = Boolean(
	import.meta.env.VITE_SUPABASE_URL?.trim() &&
		import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim(),
);

/** A share link belongs to an account, so sharing needs both. */
export const SHARE_LINKS_AVAILABLE = ACCOUNTS_AVAILABLE && Boolean(CLOUD_SHARE_ENDPOINT);
