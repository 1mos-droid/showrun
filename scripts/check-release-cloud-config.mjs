import { pathToFileURL } from "node:url";

const CLOUD_SETTINGS = [
	"VITE_CLOUD_SHARE_ENDPOINT",
	"VITE_SUPABASE_URL",
	"VITE_SUPABASE_PUBLISHABLE_KEY",
	"RECORDLY_WALLPAPER_SEARCH_URL",
];
// Showrun grew out of Recordly. Its releases must never sign people in to, or upload their
// recordings to, the servers of the original app.
const RECORDLY_HOSTS =
	/(^|\.)recordly\.dev$|(^|\.)youngchen3442\.workers\.dev$|^kgmqmaivltdolfzjrjjs\.supabase\.co$/;

export function releaseUsesCloud(env) {
	return CLOUD_SETTINGS.some((name) => env[name]?.trim());
}

// Release jobs pass these explicitly. Do not load a developer's .env.local here.
export function releaseCloudConfigErrors(env) {
	// Showrun works without an online service. Half of one would lead people to dead ends.
	if (!releaseUsesCloud(env)) return [];
	const errors = [];
	const httpsUrl = (name) => {
		try {
			const url = new URL(env[name] || "");
			if (
				url.protocol !== "https:" ||
				url.username ||
				url.password ||
				url.port ||
				url.search ||
				url.hash ||
				/YOUR_|REPLACE|example\./i.test(url.href)
			)
				throw new Error();
			if (RECORDLY_HOSTS.test(url.hostname.replace(/\.$/, "")))
				errors.push(`${name} points to a server of Recordly, not of Showrun.`);
			return url;
		} catch {
			errors.push(
				`${name} must be a configured HTTPS URL without credentials, query or fragment.`,
			);
			return null;
		}
	};
	const endpoint = httpsUrl("VITE_CLOUD_SHARE_ENDPOINT");
	if (endpoint && endpoint.pathname !== "/api/upload")
		errors.push("VITE_CLOUD_SHARE_ENDPOINT must end in /api/upload.");
	const auth = httpsUrl("VITE_SUPABASE_URL");
	if (auth && auth.pathname !== "/")
		errors.push("VITE_SUPABASE_URL must be the auth project origin.");
	const key = env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
	let publicKey = /^sb_publishable_[A-Za-z0-9_-]{16,}$/.test(key) && !/YOUR_|REPLACE/i.test(key);
	// Older Supabase projects use an anon JWT. Reject service-role JWTs explicitly.
	if (!publicKey) {
		try {
			publicKey =
				key.split(".").length === 3 &&
				JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString()).role === "anon";
		} catch {
			/* Missing or malformed public configuration. */
		}
	}
	if (!publicKey)
		errors.push("VITE_SUPABASE_PUBLISHABLE_KEY must be a public publishable key or anon JWT.");
	// Release builds search wallpapers through this service, which keeps the Unsplash key.
	const wallpaperSearch = httpsUrl("RECORDLY_WALLPAPER_SEARCH_URL");
	if (wallpaperSearch && wallpaperSearch.pathname !== "/")
		errors.push("RECORDLY_WALLPAPER_SEARCH_URL must be the wallpaper search service origin.");
	return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const errors = releaseCloudConfigErrors(process.env);
	if (errors.length) {
		console.error(errors.join("\n"));
		console.error(
			"Set all four online service settings, or none to release without accounts, share links and web wallpapers.",
		);
		process.exitCode = 1;
	} else if (releaseUsesCloud(process.env)) {
		console.log(
			"Production cloud and public sign-in configuration present. Live service validation is still required.",
		);
	} else {
		console.log(
			"No online service is set. This release has no accounts, share links or web wallpapers.",
		);
	}
}
