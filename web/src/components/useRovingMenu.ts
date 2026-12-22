import { useCallback, useEffect, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { rovingIndex } from "../engine/roving";

const MENU_ITEMS = '[role^="menuitem"]:not([disabled])';

export function useRovingMenu(ref: RefObject<HTMLElement | null>, initial = MENU_ITEMS, items = MENU_ITEMS): (e: ReactKeyboardEvent) => void {
  useEffect(() => {
    const root = ref.current;
    const start = root?.querySelector<HTMLElement>(initial) ?? root?.querySelector<HTMLElement>(items);
    start?.focus({ preventScroll: true });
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
