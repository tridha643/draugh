export const isTouchScreen = (): boolean => typeof matchMedia === "function" && matchMedia("(hover: none) and (pointer: coarse)").matches;

export const isSafari = (): boolean => typeof window !== "undefined" && "GestureEvent" in window;

export const prefersReducedMotion = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
