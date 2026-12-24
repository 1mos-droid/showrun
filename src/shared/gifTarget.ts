/**
 * What "Optimize size" aims for, as a part of the GIF's own size. Every frame only
 * holds what is new in it, so the rest has to come from fewer colors and pixels.
 */
export const GIF_TARGET_RATIO = 0.5;
