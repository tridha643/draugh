export const isTouchScreen = (): boolean => typeof matchMedia === "function" && matchMedia("(hover: none) and (pointer: coarse)").matches;

export const isSafari = (): boolean => typeof window !== "undefined" && "GestureEvent" in window;

export const prefersReducedMotion = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

// why: panels opened or closed from the keyboard skip their motion, like the tools do. Any pointer press brings it back.
export function trackInstantUi(): void {
  const root = document.documentElement;
  window.addEventListener("keydown", () => root.setAttribute("data-instant", ""), true);
  window.addEventListener("pointerdown", () => root.removeAttribute("data-instant"), true);
}
