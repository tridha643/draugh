import { LINE_ROUTINGS, type LineRouting } from "../../../src/domain/board-values";
import { STROKE_STYLES } from "../../../src/domain/geo";
import type { ArrowStyle, Edge, InkShape } from "../types";
import { isLineShape, setLineRouting } from "./riggingGeometry";

/** The user's last-picked arrow style and routing; unset fields keep each kind's own default. */
export interface ArrowPrefs {
  readonly style?: ArrowStyle;
  readonly routing?: LineRouting;
}

export const ARROW_PREFS_KEY = "desk.arrow.prefs";

/** Parses stored prefs, dropping anything unrecognized. */
export function parseArrowPrefs(raw: string | null): ArrowPrefs {
  try {
    const v: unknown = raw ? JSON.parse(raw) : null;
    if (typeof v !== "object" || v === null) return {};
    const o = v as Record<string, unknown>;
    return {
      ...(STROKE_STYLES.includes(o.style as ArrowStyle) ? { style: o.style as ArrowStyle } : {}),
      ...(LINE_ROUTINGS.includes(o.routing as LineRouting) ? { routing: o.routing as LineRouting } : {}),
    };
  } catch {
    return {};
  }
}

export function loadArrowPrefs(): ArrowPrefs {
  try {
    return parseArrowPrefs(localStorage.getItem(ARROW_PREFS_KEY));
  } catch {
    return {};
  }
}

export function saveArrowPrefs(prefs: ArrowPrefs): void {
  try {
    localStorage.setItem(ARROW_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* private mode: prefs just won't persist */
  }
}

/** A freshly drawn line or arrow in the remembered style and routing; other shapes pass through. */
export function applyArrowPrefs(shape: InkShape, prefs: ArrowPrefs): InkShape {
  if (shape.kind === "stroke" || shape.kind === "text" || !isLineShape(shape)) return shape;
  const styled = prefs.style ? { ...shape, strokeStyle: prefs.style } : shape;
  return prefs.routing ? setLineRouting(styled, prefs.routing) : styled;
}

/** The set style and routing fields only: what a new card connection inherits, or what an edge pick remembers. */
export const edgeLookFromPrefs = (prefs: Pick<Edge, "style" | "routing">): ArrowPrefs => ({
  ...(prefs.style ? { style: prefs.style } : {}),
  ...(prefs.routing ? { routing: prefs.routing } : {}),
});
