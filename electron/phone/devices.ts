// The phones Showrun can show a web app on. Each is a generic shape, named for
// what it looks like and not for any maker's product. Sizes are in CSS points,
// as the page sees them; `ratio` is how many video pixels each point gets.

export type PhoneStyle = "android" | "ios";

export type PhoneDevice = {
	id: string;
	/** What people see in menus. */
	name: string;
	width: number;
	height: number;
	ratio: number;
	style: PhoneStyle;
	/** Space the system keeps for itself, for pages that use `env(safe-area-inset-*)`. */
	safeArea: { top: number; bottom: number };
};

export const PHONES: readonly PhoneDevice[] = [
	{
		id: "compact-punch-hole",
		name: "Compact, punch hole",
		width: 360,
		height: 800,
		ratio: 3,
		style: "android",
		safeArea: { top: 32, bottom: 0 },
	},
	{
		id: "large-punch-hole",
		name: "Large, punch hole",
		width: 412,
		height: 915,
		ratio: 2.625,
		style: "android",
		safeArea: { top: 36, bottom: 0 },
	},
	{
		id: "rounded-notch",
		name: "Rounded, notch",
		width: 390,
		height: 844,
		ratio: 3,
		style: "ios",
		safeArea: { top: 47, bottom: 34 },
	},
	{
		id: "rounded-large-pill",
		name: "Rounded large, pill cutout",
		width: 430,
		height: 932,
		ratio: 2.75,
		style: "ios",
		safeArea: { top: 59, bottom: 34 },
	},
];

export const PHONE_IDS = PHONES.map((phone) => phone.id);

export function phoneDevice(id: string | undefined) {
	return PHONES.find((phone) => phone.id === id);
}

/** The video's size: the screen in pixels, rounded to even numbers for H.264. */
export function videoSize(phone: Pick<PhoneDevice, "width" | "height" | "ratio">) {
	const even = (n: number) => 2 * Math.round(n / 2);
	return { width: even(phone.width * phone.ratio), height: even(phone.height * phone.ratio) };
}

/**
 * What the browser says it is. Pages and frameworks pick their look from this:
 * Flutter reads `navigator.platform` for iOS and the user agent for Android.
 * `chrome` is the major version of Showrun's own Chromium.
 */
export function browserIdentity(style: PhoneStyle, chrome: string) {
	if (style === "ios")
		return {
			userAgent:
				"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
			platform: "iPhone",
		};
	return {
		userAgent: `Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome}.0.0.0 Mobile Safari/537.36`,
		platform: "Linux armv81",
		userAgentMetadata: {
			brands: [
				{ brand: "Chromium", version: chrome },
				{ brand: "Not=A?Brand", version: "24" },
			],
			fullVersion: `${chrome}.0.0.0`,
			platform: "Android",
			platformVersion: "14.0.0",
			architecture: "",
			model: "",
			mobile: true,
		},
	};
}

/** The built-in phones, as an agent may name them. */
export const phoneChoices = () =>
	PHONES.map(
		({ id, name, style }) => `${id} (${name}, ${style === "ios" ? "iOS" : "Android"})`,
	).join(", ");
