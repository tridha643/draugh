import type { Point } from "../../../src/domain/geo";
import { CORNER_HANDLES, EDGE_HANDLES, type BoxHandle, type RigHandle } from "./rigHandles";

export interface RigHandleSizes {
  readonly markPx: number;
  readonly grabberPx: number;
  readonly hitPx: number;
  readonly hitInsidePx: number;
  readonly stemPx: number;
  readonly edgeMinPx: number;
  readonly allCornersMinPx: number;
}

export const MOUSE_HANDLES: RigHandleSizes = { markPx: 8, grabberPx: 9, hitPx: 18, hitInsidePx: 9, stemPx: 22, edgeMinPx: 48, allCornersMinPx: 0 };
// why: a finger needs 44px, grown outward so the handles of a small card never cover the card itself.
export const TOUCH_HANDLES: RigHandleSizes = { markPx: 12, grabberPx: 14, hitPx: 44, hitInsidePx: 10, stemPx: 48, edgeMinPx: 140, allCornersMinPx: 140 };

function hitStart(sizes: RigHandleSizes, growsBack: boolean, growsForward: boolean): number {
  if (growsBack) return sizes.hitInsidePx - sizes.hitPx;
  if (growsForward) return -sizes.hitInsidePx;
  return -sizes.hitPx / 2;
}

export function handleHitOffset(handle: RigHandle, sizes: RigHandleSizes): Point {
  const isBoxHandle = [...CORNER_HANDLES, ...EDGE_HANDLES].some((box) => box === handle);
  const grows = (side: string): boolean => isBoxHandle && handle.includes(side);
  return { x: hitStart(sizes, grows("w"), grows("e")), y: hitStart(sizes, grows("n"), grows("s")) };
}

export function shownBoxHandles(widthPx: number, heightPx: number, sizes: RigHandleSizes): readonly BoxHandle[] {
  const edges = EDGE_HANDLES.filter((handle) => (handle === "n" || handle === "s" ? widthPx : heightPx) >= sizes.edgeMinPx);
  const corners = Math.max(widthPx, heightPx) >= sizes.allCornersMinPx ? CORNER_HANDLES : (["se"] as const);
  return [...edges, ...corners];
}
