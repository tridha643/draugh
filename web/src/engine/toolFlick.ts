import type { Tool } from "../types";
import type { Point } from "../../../src/domain/geo";

export interface FlickSlot {
  readonly tool: Exclude<Tool, "select">;
  readonly angle: number;
}

// why: a thumb in the corner can only aim reliably in about three directions, so each button offers three at most.
export const MORE_FLICK: readonly FlickSlot[] = [
  { tool: "text", angle: 90 },
  { tool: "erase", angle: 122 },
  { tool: "lasso", angle: 155 },
];
export const SHAPE_FLICK: readonly FlickSlot[] = [
  { tool: "rect", angle: 135 },
  { tool: "diamond", angle: 90 },
  { tool: "oval", angle: 45 },
];
export const LINE_FLICK: readonly FlickSlot[] = [
  { tool: "arrow", angle: 135 },
  { tool: "line", angle: 90 },
];

export const FLICK_RADIUS_PX = 125;
const FLICK_DEAD_PX = 32;
const FLICK_FAR_PX = 200;
const FLICK_SPREAD_DEG = 30;

export function flickOffset(angle: number): Point {
  const turn = (angle * Math.PI) / 180;
  return { x: Math.cos(turn) * FLICK_RADIUS_PX, y: -Math.sin(turn) * FLICK_RADIUS_PX };
}

export function flickedTool(slots: readonly FlickSlot[], from: Point, to: Point): FlickSlot["tool"] | null {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  if (distance < FLICK_DEAD_PX || distance > FLICK_FAR_PX) return null;
  const angle = (Math.atan2(from.y - to.y, to.x - from.x) * 180) / Math.PI;
  const missBy = (slot: FlickSlot): number => Math.abs(((angle - slot.angle + 540) % 360) - 180);
  const nearest = slots.reduce((best, slot) => (missBy(slot) < missBy(best) ? slot : best));
  return missBy(nearest) <= FLICK_SPREAD_DEG ? nearest.tool : null;
}
