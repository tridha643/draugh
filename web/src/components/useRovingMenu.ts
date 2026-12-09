import { useCallback, useEffect, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { rovingIndex } from "../engine/roving";

/** Enabled menu items, in DOM order: `menuitem`, `menuitemradio`, and `menuitemcheckbox`. */
const MENU_ITEMS = '[role^="menuitem"]:not([disabled])';

/**
 * Roving focus for an ARIA menu (or any list of `items`): on open, focus moves to the first element matching
 * `initial` (else the first item), and ArrowUp / ArrowDown / Home / End move it. Handled keys stop here so board shortcuts never also fire.
 */
export function useRovingMenu(ref: RefObject<HTMLElement | null>, initial = MENU_ITEMS, items = MENU_ITEMS): (e: ReactKeyboardEvent) => void {
  useEffect(() => {
    const root = ref.current;
    const start = root?.querySelector<HTMLElement>(initial) ?? root?.querySelector<HTMLElement>(items);
    start?.focus({ preventScroll: true });
    // Focus lands once per open; later re-renders never steal it back.
  }, []);
  return useCallback(
    (e: ReactKeyboardEvent) => {
      const list = [...(ref.current?.querySelectorAll<HTMLElement>(items) ?? [])];
      const at = document.activeElement instanceof HTMLElement ? list.indexOf(document.activeElement) : -1;
      const next = rovingIndex(e.key, at, list.length);
      if (next === null) return;
      e.preventDefault();
      e.stopPropagation();
      list[next]?.focus();
    },
    [ref, items],
  );
}
