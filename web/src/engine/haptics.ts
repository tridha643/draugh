const TICK_MS = 8;

export const tickHaptic = (): void => void navigator.vibrate?.(TICK_MS);

// why: iPhones have no vibration API. The only tick a page can get comes from a finger on a real switch, so buttons cover themselves with one.
export const TICKS_ON_SWITCH = typeof HTMLInputElement !== "undefined" && "switch" in HTMLInputElement.prototype;
