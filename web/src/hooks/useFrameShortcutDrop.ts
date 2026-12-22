import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { DomJournal } from "../engine/gesture";

export interface FrameShortcutDrop {
  readonly shortcutRef: React.RefObject<HTMLLabelElement | null>;
  readonly measureShortcut: () => void;
  readonly overShortcut: (event: ReactPointerEvent) => boolean;
  readonly trackShortcutHover: (event: ReactPointerEvent<HTMLDivElement>) => void;
}

export function useFrameShortcutDrop(journal: DomJournal): FrameShortcutDrop {
  const shortcutRef = useRef<HTMLLabelElement>(null);

  // why: pointer capture hides the element under the pointer, so a drag tests this box instead of `event.target`.
  const shortcutBox = useRef<DOMRect | null>(null);
  const overShortcut = (event: ReactPointerEvent): boolean => {
    const box = shortcutBox.current;
    return (
      !!box &&
      event.clientX >= box.left && event.clientX < box.right &&
      event.clientY >= box.top && event.clientY < box.bottom
    );
  };

  const measureShortcut = (): void => {
    shortcutBox.current = shortcutRef.current?.getBoundingClientRect() ?? null;
  };

  const trackShortcutHover = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!shortcutRef.current) return;
    const over = overShortcut(event);
    if (over !== (shortcutRef.current.dataset.over === "true")) {
      journal.attr(shortcutRef.current, "data-over", String(over));
    }
  };

  return { shortcutRef, measureShortcut, overShortcut, trackShortcutHover };
}
