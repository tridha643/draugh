import { PALETTES, type Palette } from "../../../src/domain/board-values";

/** A JSON object off the wire or a `postMessage`, before its fields are checked. */
export type Loose = Record<string, unknown>;

export const isObj = (v: unknown): v is Loose => typeof v === "object" && v !== null;

export function isPalette(value: unknown): value is Palette {
  return PALETTES.includes(value as Palette);
}
