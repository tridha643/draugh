import type { NavDirection } from "./cardOrder";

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

export const pcKey = (cap: string): string => PC_KEYS[cap] ?? cap;

export const keyLabel = (mac: string, apple: boolean): string => (apple ? mac : mac.replace(/[⌘⌥⇧]/g, (cap) => `${pcKey(cap)}+`));

export const isApplePlatform = (platform: string): boolean => /mac|iphone|ipad|ipod/i.test(platform);
