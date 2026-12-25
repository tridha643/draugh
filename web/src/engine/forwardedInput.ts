import { zoomShortcut } from "./shortcuts";

export interface ForwardedWheel {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly clientX: number;
  readonly clientY: number;
}

export interface ForwardedKey {
  readonly phase: "down" | "up";
  readonly key: string;
  readonly code: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

export interface ForwardedGesture {
  readonly phase: "start" | "change" | "end";
  readonly scale: number;
  readonly clientX: number;
  readonly clientY: number;
}

export function isForwardedShortcut(k: ForwardedKey): boolean {
  const mod = k.metaKey || k.ctrlKey;
  if (k.code === "Space") return !mod && !k.altKey;
  if (k.phase === "up" || k.altKey) return false;
  return mod ? isModShortcut(k) : isPlainShortcut(k);
}

function isModShortcut(k: ForwardedKey): boolean {
  return zoomShortcut(k) !== null || k.key.toLowerCase() === "k";
}

function isPlainShortcut(k: ForwardedKey): boolean {
  return (k.shiftKey && (k.code === "Digit1" || k.code === "Digit2")) || k.key === "?";
}

const isFiniteNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function parseForwardedWheel(d: Record<string, unknown>): ({ readonly kind: "wheel" } & ForwardedWheel) | null {
  const { deltaX, deltaY, deltaMode, clientX, clientY } = d;
  if (!isFiniteNum(deltaX) || !isFiniteNum(deltaY) || !isFiniteNum(clientX) || !isFiniteNum(clientY)) return null;
  const mode = deltaMode === 1 || deltaMode === 2 ? deltaMode : 0;
  return { kind: "wheel", deltaX, deltaY, deltaMode: mode, ctrlKey: d.ctrlKey === true, metaKey: d.metaKey === true, shiftKey: d.shiftKey === true, clientX, clientY };
}

export function parseForwardedGesture(d: Record<string, unknown>): ({ readonly kind: "gesture" } & ForwardedGesture) | null {
  const { phase, scale, clientX, clientY } = d;
  if (phase !== "start" && phase !== "change" && phase !== "end") return null;
  if (!isFiniteNum(scale) || scale <= 0 || !isFiniteNum(clientX) || !isFiniteNum(clientY)) return null;
  return { kind: "gesture", phase, scale, clientX, clientY };
}

export function parseForwardedKey(d: Record<string, unknown>): ({ readonly kind: "key" } & ForwardedKey) | null {
  if ((d.phase !== "down" && d.phase !== "up") || typeof d.key !== "string" || typeof d.code !== "string") return null;
  const key: ForwardedKey = { phase: d.phase, key: d.key, code: d.code, metaKey: d.metaKey === true, ctrlKey: d.ctrlKey === true, shiftKey: d.shiftKey === true, altKey: d.altKey === true };
  return isForwardedShortcut(key) ? { kind: "key", ...key } : null;
}
