import { isObj } from "./loose";

export interface AnchorRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export const SERVER_ELEMENT_CAPS = { selector: 240, tag: 40, textSnippet: 240, outerHtmlSnippet: 600 } as const;

export const cappedText = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
export const finiteOrZero = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

const SERVER_STYLE_CAPS = { entries: 24, key: 40, value: 160 } as const;

export function cappedStyles(v: unknown): Readonly<Record<string, string>> | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const entries = Object.entries(v)
    .filter((e): e is [string, string] => typeof e[1] === "string" && e[0].length <= SERVER_STYLE_CAPS.key)
    .slice(0, SERVER_STYLE_CAPS.entries)
    .map(([k, value]) => [k, value.slice(0, SERVER_STYLE_CAPS.value)] as const);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export function toRect(v: unknown): AnchorRect {
  const r = isObj(v) ? v : {};
  return { x: finiteOrZero(r.x), y: finiteOrZero(r.y), w: finiteOrZero(r.w), h: finiteOrZero(r.h) };
}
