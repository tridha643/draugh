import type { NavDirection } from "./cardOrder";

/**
 * A shortcut that only looks around: open the Quick Switcher or the shortcut sheet, find or fit, clear the
 * selection, open the selected card, or step to the next card in a direction. None of them edits the board, so
 * read-only viewers keep every one.
 */
export type NavShortcut = "palette" | "shortcuts" | "search" | "fit" | "escape" | "open" | NavDirection;

interface NavKey {
  readonly key: string;
  readonly code: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

const STEP_KEYS: Readonly<Record<string, NavDirection>> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

/** The navigation shortcut a key event asks for, or null when it is an editing shortcut or no shortcut at all. */
export function navShortcut(e: NavKey): NavShortcut | null {
  if (e.metaKey || e.ctrlKey) return !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k" ? "palette" : null;
  if (e.key === "Escape") return "escape";
  if (e.shiftKey && e.code === "Digit1") return "fit";
  if (e.altKey) return null;
  if (e.key === "?") return "shortcuts";
  if (e.shiftKey) return null;
  if (e.key === "/") return "search";
  if (e.key === "Enter") return "open";
  return STEP_KEYS[e.key] ?? null;
}

const PC_KEYS: Readonly<Record<string, string>> = { "⌘": "Ctrl", "⌥": "Alt", "⇧": "Shift", "⌫": "Backspace" };

/** The PC name of a Mac key cap, or the cap itself. */
export const pcKey = (cap: string): string => PC_KEYS[cap] ?? cap;

/** A shortcut written with Mac glyphs, as this keyboard prints it: `⌘⇧Z` stays, or becomes `Ctrl+Shift+Z`. */
export const keyLabel = (mac: string, apple: boolean): string => (apple ? mac : mac.replace(/[⌘⌥⇧]/g, (cap) => `${pcKey(cap)}+`));

/** True on Apple keyboards, where the command key is ⌘ rather than Ctrl. */
export const isApplePlatform = (platform: string): boolean => /mac|iphone|ipad|ipod/i.test(platform);
