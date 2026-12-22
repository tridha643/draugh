import type { Bounds } from "../../../src/domain/geo";

/** Keeps the floating selection toolbar clear of the bottom dock. */
export const BOTTOM_SAFE_PX = 76;
const GAP_PX = 10;
const EDGE_PX = 8;

export interface ToolbarPlacementInput {
  /** Selection box in host (screen) px. */
  readonly anchor: Bounds;
  readonly size: { readonly w: number; readonly h: number };
  readonly viewport: { readonly w: number; readonly h: number };
  /** Extra space above the box (rotation stem). */
  readonly clearance: number;
  /** Fixed chrome the toolbar must not cover, such as the minimap. */
  readonly avoid?: readonly Bounds[];
}

export interface ToolbarPlacement {
  readonly x: number;
  readonly y: number;
  readonly below: boolean;
}

const overlaps = (a: Bounds, b: Bounds): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(v, hi));

/** Above the selection when it fits, else below; never under the dock, never over avoided chrome. */
export function placeToolbar({ anchor, size, viewport, clearance, avoid = [] }: ToolbarPlacementInput): ToolbarPlacement {
  const maxY = Math.max(EDGE_PX, viewport.h - size.h - BOTTOM_SAFE_PX);
  const aboveY = anchor.y - GAP_PX - clearance - size.h;
  const below = aboveY < EDGE_PX;
  let y = clamp(below ? anchor.y + anchor.h + GAP_PX : aboveY, EDGE_PX, maxY);
  let x = clamp(anchor.x + anchor.w / 2 - size.w / 2, EDGE_PX, Math.max(EDGE_PX, viewport.w - size.w - EDGE_PX));
  for (const rect of avoid) {
    if (!overlaps({ x, y, w: size.w, h: size.h }, rect)) continue;
    const leftX = rect.x - size.w - GAP_PX;
    if (leftX >= EDGE_PX) x = leftX;
    else y = clamp(rect.y - size.h - GAP_PX, EDGE_PX, maxY);
  }
  return { x, y, below };
}
