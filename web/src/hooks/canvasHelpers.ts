import type { SnapHit } from "../engine/snap";
import { targetKey } from "../engine/snapTargets";
import type { Point } from "../../../src/domain/geo";

export const DIVE_MARK_SETTLE_MS = 320;
export const ARROW_KEYS: Readonly<Record<string, Point>> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

export function snapHitsKey(hits: readonly SnapHit[]): string {
  return hits.map((hit) => `${targetKey(hit.target.kind, hit.target.id)}:${hit.anchor}`).join("|");
}
