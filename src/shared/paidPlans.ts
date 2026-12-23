/**
 * Showrun has no paid plan. Everything in the app is free, also for work, so
 * nothing may show a price, ask for an upgrade or lock a feature.
 *
 * The checkout and licence code that came with Recordly stays behind this
 * switch for paid extras that may come later. Turn it on only when there is a
 * Showrun plan to sell and a Showrun server that sells it. Release builds
 * leave the setting out.
 */
export const PAID_PLANS = import.meta.env.VITE_PAID_PLANS === "1";
