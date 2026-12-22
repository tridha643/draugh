import { useEffect, type RefObject } from "react";

const FOCUSABLE = "button:not([disabled]), input[type=range], a[href], video[controls]";

const focusStopsIn = (root: HTMLElement | null): HTMLElement[] => [...(root?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];

export function useDiveFocusTrap(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>("[data-dive-close] button")?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent): void => {
      const stops = focusStopsIn(ref.current);
      const first = stops[0];
      const last = stops.at(-1);
      if (e.key !== "Tab" || !first || !last) return;
      const at = document.activeElement;
      const inside = at instanceof HTMLElement && stops.includes(at);
      if (inside && at !== (e.shiftKey ? first : last)) return;
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [ref]);
}
