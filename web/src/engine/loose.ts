import { PALETTES, type Palette } from "../../../src/domain/board-values";

export type Loose = Record<string, unknown>;

export const isObj = (v: unknown): v is Loose => typeof v === "object" && v !== null;

export function isPalette(value: unknown): value is Palette {
  return PALETTES.includes(value as Palette);
}
