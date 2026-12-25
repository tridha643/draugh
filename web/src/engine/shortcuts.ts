import type { NavDirection } from "./boardNavigation";

export type NavShortcut = "palette" | "shortcuts" | "search" | "fit" | "fit-selection" | "escape" | "open" | NavDirection;

interface NavKey {
  readonly key: string;
  readonly code: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

const STEP_KEYS: Readonly<Record<string, NavDirection>> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

export function navShortcut(e: NavKey): NavShortcut | null {
  if (e.metaKey || e.ctrlKey) return !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k" ? "palette" : null;
  if (e.key === "Escape") return "escape";
  if (e.shiftKey && e.code === "Digit1") return "fit";
  if (e.altKey) return null;
  if (e.shiftKey && e.code === "Digit2") return "fit-selection";
  if (e.key === "?") return "shortcuts";
  if (e.shiftKey) return null;
  if (e.key === "/") return "search";
  if (e.key === "Enter") return "open";
  return STEP_KEYS[e.key] ?? null;
}

const PC_KEYS: Readonly<Record<string, string>> = { "⌘": "Ctrl", "⌥": "Alt", "⇧": "Shift", "⌫": "Backspace" };

export const pcKey = (cap: string): string => PC_KEYS[cap] ?? cap;

export const keyLabel = (mac: string, apple: boolean): string => (apple ? mac : mac.replace(/[⌘⌥⇧]/g, (cap) => `${pcKey(cap)}+`));

export const isApplePlatform = (platform: string): boolean => /mac|iphone|ipad|ipod/i.test(platform);

export interface KeyLike {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
}

export function historyShortcut(event: KeyLike): "undo" | "redo" | null {
  if (!(event.metaKey || event.ctrlKey)) return null;
  const key = event.key.toLowerCase();
  if (key === "z") return event.shiftKey ? "redo" : "undo";
  if (key === "y" && event.ctrlKey) return "redo";
  return null;
}

const ZOOM_SHORTCUTS = [
  { step: 1, keys: ["+", "="], codes: ["Equal", "NumpadAdd"] },
  { step: -1, keys: ["-", "_"], codes: ["Minus", "NumpadSubtract"] },
  { step: 0, keys: ["0"], codes: ["Digit0", "Numpad0"] },
] as const;

export function zoomShortcut(
  event: Omit<KeyLike, "shiftKey"> & { readonly code: string },
): 1 | -1 | 0 | null {
  if (!(event.metaKey || event.ctrlKey)) return null;
  const pressed = ZOOM_SHORTCUTS.find(
    ({ keys, codes }: { keys: readonly string[]; codes: readonly string[] }) =>
      keys.includes(event.key) || codes.includes(event.code),
  );
  return pressed?.step ?? null;
}
