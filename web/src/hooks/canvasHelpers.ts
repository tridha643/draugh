import type { SnapHit } from "../engine/snap";
import { targetKey } from "../engine/snapTargets";
import type { Point } from "../../../src/domain/geo";

export const CAMERA_SETTLE_MS = 120;
export const CAMERA_SAVE_MS = 150;
export const CONNECTION_GRACE_MS = 600;
export const DIVE_MARK_SETTLE_MS = 320;
export const SIDEBAR_INSET_PX = 260;
export const ACTIVITY_INSET_PX = 320;
export const TIDY_SPRING_MS = 420;
export const ARROW_KEYS: Readonly<Record<string, Point>> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

export function snapHitsKey(hits: readonly SnapHit[]): string {
  return hits.map((hit) => `${targetKey(hit.target.kind, hit.target.id)}:${hit.anchor}`).join("|");
}
