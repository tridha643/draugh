import type { Tool } from "../types";

/** Everything the ⋮ menu can pin onto the hotpath: canvas tools plus one-shot insert / generate actions. */
export type PinId = Exclude<Tool, "select"> | "image" | "embed" | "text-to-diagram" | "mermaid" | "wireframe" | "tidy-tree";

export const DOCK_PINS_KEY = "desk.dock.pins";
export const DEFAULT_PINS: readonly PinId[] = ["pen", "arrow", "note"];
export const MAX_PINS = 10;

const isPinList = (v: unknown, valid: ReadonlySet<string>): v is PinId[] =>
  Array.isArray(v) && v.every((id) => typeof id === "string" && valid.has(id));

/** Stored pins, or the defaults when nothing (or garbage) is stored. Dedupes and caps at `MAX_PINS`. */
export function parsePins(raw: string | null, valid: ReadonlySet<string>): PinId[] {
  if (raw === null) return [...DEFAULT_PINS];
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPinList(parsed, valid) ? [...new Set(parsed)].slice(0, MAX_PINS) : [...DEFAULT_PINS];
  } catch {
    return [...DEFAULT_PINS];
  }
}

/** Pin appends to the hotpath (no-op at `MAX_PINS`); unpin removes. */
export function togglePin(pins: readonly PinId[], id: PinId): PinId[] {
  if (pins.includes(id)) return pins.filter((p) => p !== id);
  return pins.length >= MAX_PINS ? [...pins] : [...pins, id];
}

export const isCustomized = (pins: readonly PinId[]): boolean =>
  pins.length !== DEFAULT_PINS.length || pins.some((p, i) => p !== DEFAULT_PINS[i]);

type PinStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function loadPins(storage: PinStorage | null, valid: ReadonlySet<string>): PinId[] {
  try {
    return parsePins(storage?.getItem(DOCK_PINS_KEY) ?? null, valid);
  } catch {
    return [...DEFAULT_PINS];
  }
}

/** Defaults are stored as "nothing stored", so a reset leaves `localStorage` clean. */
export function savePins(storage: PinStorage | null, pins: readonly PinId[]): void {
  try {
    if (isCustomized(pins)) storage?.setItem(DOCK_PINS_KEY, JSON.stringify(pins));
    else storage?.removeItem(DOCK_PINS_KEY);
  } catch {
    /* private mode: pins just won't persist */
  }
}
